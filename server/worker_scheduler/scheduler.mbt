///|
/// One authorized Ticket execution bound to an Assignment.
pub struct Turn {
  channel : Int64
  worker_name : String
  enabled : Bool
  session : Int64
  assignment : Int64
  ticket : Int64
  origin_event_id : Int64
  thread_id : Int64
  title : String
  brief : String
  purpose : String
  events : Array[Json]
  images : Array[@attachments.ImageData]
}

///|
/// The Worker reported a terminal failure which retrying cannot resolve.
pub(all) suberror WorkerStopped {
  WorkerStopped(String)
}

///|
/// A built-in Worker executes one Ticket and returns its final text to Servant.
pub(open) trait Agent {
  async fn run(Self, Turn) -> String
}

///|
async fn prepare(
  db : @database.DB,
  ticket : Int64,
  files : &@files.FileStore?,
) -> Turn? {
  db.with_transaction(tx => {
    let lookup =
      #|SELECT a.id,t.title,t.brief,a.agent_session_id,t.channel_id,
      #| COALESCE(c.config->>'purpose',''),a.worker_name,
      #| EXISTS(SELECT FROM channel_worker_grants g WHERE g.channel_id=t.channel_id AND g.worker_name=a.worker_name AND g.enabled AND (g.snapshot - 'type') = (a.worker_snapshot - 'type')),
      #| t.origin_event_id,e.thread_id,e.meta->>'message_id'
      #|FROM tickets t JOIN events e ON e.id=t.origin_event_id
      #|JOIN channels c ON c.id=t.channel_id
      #|JOIN assignments a ON a.ticket_id=t.id
      #|WHERE t.id=$1 AND t.status='open' AND a.state IN ('pending','running')
      #|FOR UPDATE OF t,a
    guard tx.query_opt(lookup, params=[ticket]) is Some(row) else {
      return None
    }
    let assignment : Int64 = row.get(0)
    let title : String = row.get(1)
    let brief : String = row.get(2)
    let existing_session : Int64? = row.get(3)
    let channel : Int64 = row.get(4)
    let purpose : String = row.get(5)
    let worker_name : String = row.get(6)
    let enabled : Bool = row.get(7)
    let origin_event_id : Int64 = row.get(8)
    let thread_id : Int64 = row.get(9)
    let message_id : String? = row.get(10)
    let events =
      #|WITH recent AS (
      #| SELECT e.id FROM events e
      #| WHERE e.thread_id=$1
      #| ORDER BY e.id DESC LIMIT 20
      #|), ctx AS (
      #| SELECT id FROM recent UNION SELECT $3::bigint
      #|), attached AS (
      #| SELECT te.event_id AS id FROM ticket_events te
      #| WHERE te.ticket_id=$2
      #|)
      #|SELECT json_build_object('id',e.id::text,'kind',e.kind,'actor',e.actor,
      #| 'time',e.occurred_at::text,'human',e.is_human,'text',e.content_snapshot)
      #|FROM events e
      #|WHERE e.id IN (SELECT id FROM ctx UNION SELECT id FROM attached)
      #|ORDER BY e.id ASC
    let context_events : Array[Json] = tx
      .query_all(events, params=[thread_id, ticket, origin_event_id])
      .map(row => (row.get(0) : Json))
    ignore(
      tx.execute(
        "UPDATE ticket_events SET processed_by_assignment_id=$2 WHERE ticket_id=$1 AND processed_by_assignment_id IS NULL",
        params=[ticket, assignment],
      ),
    )
    let attached_message_ids : Array[Int64] = tx
      .query_all(
        (
          #|SELECT DISTINCT (e.meta->>'message_id')::bigint
          #|FROM events e JOIN ticket_events te ON te.event_id=e.id
          #|WHERE te.ticket_id=$1
          #|AND (te.processed_by_assignment_id IS NULL OR te.processed_by_assignment_id=$2)
          #|AND e.meta->>'message_id' ~ '^[0-9]+$'
          #|ORDER BY 1
        ),
        params=[ticket, assignment],
      )
      .map(row => (row.get(0) : Int64))
    let message_ids : Array[Int64] = []
    let origin_message : Int64? = match message_id {
      Some(raw) => Some(@string.parse_int64(raw)) catch { _ => None }
      None => None
    }
    match origin_message {
      Some(id) => message_ids.push(id)
      None => ()
    }
    for id in attached_message_ids {
      if !message_ids.contains(id) {
        message_ids.push(id)
      }
    }
    let images : Array[@attachments.ImageData] = match files {
      Some(store) => @attachments.load_base64(tx, store, message_ids)
      None => []
    }
    let session : Int64 = match existing_session {
      Some(id) => id
      None => {
        let create =
          #|INSERT INTO agent_sessions(channel_id,role,alias)
          #|VALUES ($1,'worker','worker-'||gen_random_uuid()) RETURNING id
        tx.query_one(create, params=[channel]).get(0)
      }
    }
    ignore(
      tx.execute(
        "UPDATE assignments SET state='running',agent_session_id=$2,started_at=COALESCE(started_at,now()),idle_at=NULL WHERE id=$1",
        params=[assignment, session],
      ),
    )
    ignore(
      tx.execute(
        "UPDATE agent_sessions SET status='running',updated_at=now() WHERE id=$1",
        params=[session],
      ),
    )
    Some({
      session,
      assignment,
      ticket,
      origin_event_id,
      thread_id,
      channel,
      worker_name,
      enabled,
      title,
      brief,
      purpose,
      events: context_events,
      images,
    })
  })
}

///|
async fn finish_turn(
  db : @database.DB,
  queues : @jobs.Queues,
  turn : Turn,
  text : String,
  failed~ : Bool = false,
) -> Unit {
  guard !text.trim().is_empty() else { fail("Empty worker response") }
  db.with_transaction(tx => {
    ignore(
      tx.query_opt("SELECT id FROM channels WHERE id=$1 FOR UPDATE", params=[
        turn.channel,
      ]),
    )
    guard tx.query_opt("SELECT id FROM tickets WHERE id=$1 FOR UPDATE", params=[
        turn.ticket,
      ])
      is Some(_) else {
      return
    }
    let update =
      #|UPDATE assignments SET state='ended',ended_at=now(),idle_at=now(),
      #| delivered_at=CASE WHEN $2 THEN delivered_at ELSE now() END,
      #| delivery_error=CASE WHEN $2 THEN $3::text END,delivery_failed_at=CASE WHEN $2 THEN now() END,
      #| ended_reason=CASE WHEN $2 THEN 'failed' ELSE 'completed' END
      #|WHERE id=$1 AND state='running' RETURNING agent_session_id
    guard tx.query_opt(update, params=[turn.assignment, failed, text])
      is Some(row) else {
      return
    }
    let session : Int64 = row.get(0)
    let kind = if failed { "worker_failed" } else { "worker_response" }
    let body = if failed { text } else { text }
    ignore(
      tx.execute(
        (
          #|INSERT INTO events(channel_id,thread_id,kind,assignment_id,request_event_id,alias,occurred_at,content_snapshot)
          #|VALUES($1,$2,$3,$4,$5,$7,now(),$6)
          #|ON CONFLICT(alias) DO NOTHING
        ),
        params=[
          turn.channel,
          turn.thread_id,
          kind,
          turn.assignment,
          turn.origin_event_id,
          body,
          "worker-report-\{turn.assignment}",
        ],
      ),
    )
    ignore(
      tx.execute(
        "UPDATE agent_sessions SET status=$2,updated_at=now() WHERE id=$1",
        params=[session, if failed { "waiting" } else { "idle" }],
      ),
    )
    let pending_attachments : Bool = tx
      .query_one(
        "SELECT EXISTS(SELECT 1 FROM ticket_events WHERE ticket_id=$1 AND processed_by_assignment_id IS NULL)",
        params=[turn.ticket],
      )
      .get(0)
    if pending_attachments {
      let next =
        #|INSERT INTO assignments(ticket_id,alias,worker_name,worker_snapshot)
        #|SELECT t.id,'assignment-'||t.id||'-'||(SELECT count(*)+1 FROM assignments WHERE ticket_id=t.id),
        #| a.worker_name,a.worker_snapshot
        #|FROM tickets t JOIN assignments a ON a.id=$2
        #|WHERE t.id=$1 AND t.status='open'
        #|AND NOT EXISTS(SELECT 1 FROM assignments x WHERE x.ticket_id=t.id AND x.state IN ('pending','running'))
        #|RETURNING id,worker_name
      if tx.query_opt(next, params=[turn.ticket, turn.assignment]) is Some(row) {
        let worker_name : String = row.get(1)
        ignore(
          @jobs.dispatch.enqueue(
            queues.tasks,
            tx,
            args=turn.ticket,
            queue_name=@jobs.worker_queue(worker_name),
          ),
        )
      }
    }
  })
}

///|
async fn end_stopped(db : @database.DB, ticket : Int64) -> Unit {
  let sql =
    #|UPDATE agent_sessions s SET status='ended',ended_at=now(),updated_at=now()
    #|FROM assignments a
    #|WHERE a.ticket_id=$1 AND a.agent_session_id=s.id
    #|AND a.state='ended' AND a.ended_reason='ticket_stopped' AND s.status <> 'ended'
  ignore(db.execute(sql, params=[ticket]))
}

///|
async fn execute(db : @database.DB, turn : Turn, agent : &Agent) -> String? {
  @async.with_task_group(group => {
    group.spawn_bg(no_wait=true, () => {
      while true {
        @async.sleep(1000)
        if db.query_opt(
            "SELECT id FROM assignments WHERE id=$1 AND state='running'",
            params=[turn.assignment],
          )
          is None {
          group.return_immediately(None)
        }
      }
    })
    Some(agent.run(turn))
  })
}

///|
/// Run one delegated Ticket and atomically notify Servant of its outcome.
/// Transient errors reuse the AgentSession until the task exhausts its retries.
pub fn handler(
  db : @database.DB,
  queues : @jobs.Queues,
  agents : Map[String, &Agent],
  files~ : &@files.FileStore? = None,
) -> @tasks.TaskHandler {
  @jobs.dispatch.bind((ctx, ticket) => {
    @jobs.serialized(
      db,
      -ticket,
      queues.tasks,
      @jobs.dispatch,
      ticket,
      queue_name=ctx.task_result.queue_name,
      () => {
        end_stopped(db, ticket)
        guard prepare(db, ticket, files) is Some(turn) else { return }
        guard turn.enabled && agents.get(turn.worker_name) is Some(agent) else {
          finish_turn(
            db,
            queues,
            turn,
            "Worker is unavailable for this Channel",
            failed=true,
          )
          return
        }
        let outcome : Result[Unit, Error] = try {
          if execute(db, turn, agent) is Some(text) {
            finish_turn(db, queues, turn, text)
          } else {
            end_stopped(db, ticket)
          }
          Ok(())
        } catch {
          e => Err(e)
        }
        match outcome {
          Ok(_) => ()
          Err(e) => {
            if @async.is_being_cancelled() {
              raise e
            }
            if e is WorkerStopped(_) ||
              ctx.attempt >= ctx.task_result.max_attempts {
              let reason = match e {
                WorkerStopped(reason) => reason
                _ => e.to_string()
              }
              finish_turn(db, queues, turn, reason, failed=true)
              if e is WorkerStopped(_) {
                return
              }
            } else {
              let failure =
                #|WITH failed AS (
                #| UPDATE assignments SET delivery_error=$2,delivery_failed_at=now()
                #| WHERE id=$1 AND state='running' RETURNING agent_session_id
                #|) UPDATE agent_sessions SET status='waiting',updated_at=now()
                #|WHERE id IN (SELECT agent_session_id FROM failed)
              ignore(
                db.execute(failure, params=[turn.assignment, e.to_string()]),
              )
            }
            raise e
          }
        }
      },
    )
    Json::null()
  })
}
