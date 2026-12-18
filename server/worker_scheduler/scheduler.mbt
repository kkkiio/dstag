///|
/// One authorized turn with the exact Input IDs used for delivery and recovery.
pub struct Turn {
  channel : Int64
  worker_name : String
  enabled : Bool
  session : Int64
  assignment : Int64
  title : String
  purpose : String
  scope : String
  inputs : Array[Json]
  images : Array[@attachments.ImageData]
  ids : Array[Int64]
  remote : String?
  submission : String?
  delivered : Bool
  priv db : @database.DB
}

///|
/// The provider reported a terminal failure which reconnecting cannot resolve.
pub(all) suberror WorkerStopped {
  WorkerStopped(String)
}

///|
/// An execution provider persists a new binding before sending its first prompt.
/// A resumed turn uses the same remote session. The final text returns to the Router.
pub(open) trait Agent {
  async fn run(Self, Turn, bind~ : async (String) -> Unit) -> String
  async fn terminate(Self, String) -> Unit
}

///|
async fn prepare(
  db : @database.DB,
  ticket : Int64,
  files : &@files.FileStore?,
) -> Turn? {
  db.with_transaction(tx => {
    let lookup =
      #|SELECT a.id,t.title,m.scope,s.state_snapshot->>'remote_id',a.agent_session_id,t.channel_id,
      #| COALESCE(c.config->>'purpose',''),a.worker_name,EXISTS(SELECT FROM channel_worker_grants g WHERE g.channel_id=t.channel_id AND g.worker_name=a.worker_name AND g.enabled AND g.snapshot=a.worker_snapshot),
      #| s.state_snapshot->>'pending_input',s.state_snapshot->>'submission'
      #|FROM tickets t JOIN mandates m ON m.id=t.mandate_id
      #|JOIN channels c ON c.id=t.channel_id
      #|JOIN assignments a ON a.ticket_id=t.id
      #|LEFT JOIN agent_sessions s ON s.id=a.agent_session_id
      #|WHERE t.id=$1 AND t.status='open' AND a.state IN ('pending','running')
      #|FOR UPDATE OF t,a
    guard tx.query_opt(lookup, params=[ticket]) is Some(row) else {
      return None
    }
    let assignment : Int64 = row.get(0)
    let pending =
      #|SELECT i.id,json_build_object('id',i.id::text,'kind',i.kind,'context',i.is_context,
      #| 'text',COALESCE(tr.content_snapshot,i.note,i.payload::text),
      #| 'attachments',COALESCE((
      #|   SELECT json_agg(json_build_object('id',a.id,'name',a.name,'content_type',a.content_type,'size',a.size) ORDER BY a.created_at,a.id)
      #|   FROM dschat_attachments a
      #|   WHERE a.message_id=CASE WHEN tr.meta->>'message_id' ~ '^[0-9]+$' THEN (tr.meta->>'message_id')::bigint END
      #| ),'[]'::json)),i.delivered_at IS NOT NULL,
      #| CASE WHEN tr.meta->>'message_id' ~ '^[0-9]+$' THEN (tr.meta->>'message_id')::bigint END
      #|FROM inputs i LEFT JOIN triggers tr ON tr.id=i.trigger_id
      #|WHERE i.ticket_id=$1 AND i.failed_at IS NULL AND
      #| CASE WHEN $2::text IS NULL THEN i.delivered_at IS NULL ELSE i.id=$2::bigint END
      #| ORDER BY i.created_at,i.id LIMIT 1
    let rows = tx.query_all(pending, params=[ticket, (row.get(9) : String?)])
    guard !rows.is_empty() else { return None }
    let message_id : Int64? = rows[0].get(3)
    let images : Array[@attachments.ImageData] = match files {
      Some(store) =>
        match message_id {
          Some(id) => @attachments.load_base64(tx, store, [id])
          None => []
        }
      None => []
    }
    let session : Int64 = match (row.get(4) : Int64?) {
      Some(id) => id
      None => {
        let create =
          #|INSERT INTO agent_sessions(channel_id,role,alias)
          #|VALUES ($1,'worker','worker-'||gen_random_uuid()) RETURNING id
        tx.query_one(create, params=[(row.get(5) : Int64)]).get(0)
      }
    }
    let start =
      #|UPDATE assignments SET state='running',agent_session_id=$2,started_at=COALESCE(started_at,now()),
      #| idle_at=NULL
      #|WHERE id=$1
    ignore(tx.execute(start, params=[assignment, session]))
    ignore(
      tx.execute(
        "UPDATE agent_sessions SET status='running',updated_at=now() WHERE id=$1",
        params=[session],
      ),
    )
    Some({
      session,
      assignment,
      channel: row.get(5),
      worker_name: row.get(7),
      enabled: row.get(8),
      title: row.get(1),
      purpose: row.get(6),
      scope: row.get(2),
      remote: row.get(3),
      db,
      submission: row.get(10),
      delivered: rows[0].get(2),
      ids: rows.map(r => r.get(0)),
      inputs: rows.map(r => r.get(1)),
      images,
    })
  })
}

///|
async fn bind_session(
  db : @database.DB,
  assignment : Int64,
  remote : String,
) -> Unit {
  let sql =
    #|UPDATE agent_sessions s SET state_snapshot=jsonb_build_object('remote_id',$2::text),updated_at=now()
    #|FROM assignments a WHERE a.id=$1 AND a.agent_session_id=s.id AND a.state='running'
    #|AND s.state_snapshot->>'remote_id' IS NULL RETURNING s.id
  ignore(db.query_one(sql, params=[assignment, remote]))
}

///|
/// Persist an Input's submission identity before writing to a remote connection.
/// A lost acknowledgement must be reconciled against this key before any retry.
pub async fn Turn::begin_submission(self : Turn) -> String {
  let sql =
    #|UPDATE agent_sessions s SET state_snapshot=s.state_snapshot ||
    #| jsonb_build_object('pending_input',$2::bigint,'submission',gen_random_uuid()),updated_at=now()
    #|FROM assignments a WHERE a.id=$1 AND a.agent_session_id=s.id AND a.state='running'
    #|AND NOT (s.state_snapshot ? 'pending_input') RETURNING s.state_snapshot->>'submission'
  self.db.query_one(sql, params=[self.assignment, self.ids[0]]).get(0)
}

///|
/// Record remote acceptance independently of the eventual worker outcome.
pub async fn Turn::accept_submission(self : Turn, key : String) -> Unit {
  let sql =
    #|UPDATE inputs i SET delivered_at=COALESCE(i.delivered_at,now()),delivered_to_assignment_id=a.id
    #|FROM assignments a JOIN agent_sessions s ON s.id=a.agent_session_id
    #|WHERE a.id=$1 AND a.state='running' AND i.id=$2 AND i.ticket_id=a.ticket_id
    #|AND s.state_snapshot->>'submission'=$3 AND i.failed_at IS NULL RETURNING i.id
  ignore(self.db.query_one(sql, params=[self.assignment, self.ids[0], key]))
}

///|
async fn finish_turn(
  db : @database.DB,
  queues : @jobs.Queues,
  turn : Turn,
  text : String,
  failed~ : Bool = false,
  progress~ : &@orchestration.ProgressSink? = None,
) -> Unit {
  guard !text.trim().is_empty() else { fail("Empty worker response") }
  let request : Int64? = db.with_transaction(tx => {
    let update =
      #|UPDATE assignments SET idle_at=now(),
      #| delivered_at=CASE WHEN $2 THEN delivered_at ELSE now() END,
      #| delivery_error=CASE WHEN $2 THEN $3::text END,delivery_failed_at=CASE WHEN $2 THEN now() END
      #|WHERE id=$1 AND state='running' RETURNING agent_session_id,ticket_id
    guard tx.query_opt(update, params=[turn.assignment, failed, text])
      is Some(row) else {
      return None
    }
    let session : Int64 = row.get(0)
    let ticket : Int64 = row.get(1)
    let outcome =
      #|WITH delivered AS (
      #| UPDATE inputs SET delivered_to_assignment_id=$1,delivered_at=CASE WHEN NOT $4 THEN COALESCE(delivered_at,now()) ELSE delivered_at END,
      #| failed_at=CASE WHEN $4 THEN now() END
      #| WHERE ticket_id=$2 AND id=$3 AND (delivered_at IS NULL OR delivered_to_assignment_id=$1) AND failed_at IS NULL
      #| RETURNING id,trigger_id
      #|)
      #|INSERT INTO triggers(channel_id,kind,assignment_id,request_trigger_id,alias,occurred_at,content_snapshot,available_at)
      #|SELECT t.channel_id,CASE WHEN $4 THEN 'worker_failed' ELSE 'worker_response' END,
      #| $1,d.trigger_id,'worker-input-'||d.id,now(),$5,now()
      #|FROM tickets t CROSS JOIN delivered d WHERE t.id=$2 RETURNING channel_id,request_trigger_id
    let outcome_row = tx.query_one(outcome, params=[
      turn.assignment,
      ticket,
      turn.ids[0],
      failed,
      if failed {
        "Worker could not complete this request."
      } else {
        text
      },
    ])
    let channel : Int64 = outcome_row.get(0)
    ignore(
      tx.execute(
        "UPDATE agent_sessions SET status=$2,state_snapshot=state_snapshot-'submission'-'pending_input',updated_at=now() WHERE id=$1",
        params=[session, if failed { "waiting" } else { "idle" }],
      ),
    )
    ignore(@jobs.evaluate.enqueue(queues.tasks, tx, args=channel))
    (outcome_row.get(1) : Int64?)
  })
  if failed && progress is Some(sink) && request is Some(trigger) {
    match @orchestration.eval_target(db, trigger) {
      Some(target) =>
        if target.thread is Some(key) {
          sink.input_failed(db, turn.channel, [key]) catch {
            _ => ()
          }
        }
      None => ()
    }
  }
}

///|
async fn terminate_stopped(
  db : @database.DB,
  ticket : Int64,
  agents : Map[String, &Agent],
) -> Unit {
  let sql =
    #|SELECT s.id,s.state_snapshot->>'remote_id',a.worker_name FROM assignments a
    #|JOIN agent_sessions s ON s.id=a.agent_session_id
    #|WHERE a.ticket_id=$1 AND a.state='ended' AND a.ended_reason='ticket_stopped'
    #|AND s.status <> 'ended'
  for row in db.query_all(sql, params=[ticket]) {
    if (row.get(1) : String?) is Some(remote) {
      guard agents.get(row.get(2)) is Some(agent) else { continue }
      agent.terminate(remote)
    }
    ignore(
      db.execute(
        "UPDATE agent_sessions SET status='ended',ended_at=now() WHERE id=$1",
        params=[(row.get(0) : Int64)],
      ),
    )
  }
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
    Some(
      agent.run(turn, bind=remote => bind_session(db, turn.assignment, remote)),
    )
  })
}

///|
/// Run one delegated Input and atomically notify the Router of its outcome.
/// Transient errors reuse the AgentSession until the task exhausts its retries.
pub fn handler(
  db : @database.DB,
  queues : @jobs.Queues,
  agents : Map[String, &Agent],
  files~ : &@files.FileStore? = None,
  progress~ : &@orchestration.ProgressSink? = None,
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
        terminate_stopped(db, ticket, agents)
        guard prepare(db, ticket, files) is Some(turn) else { return }
        guard turn.enabled && agents.get(turn.worker_name) is Some(agent) else {
          finish_turn(
            db,
            queues,
            turn,
            "Worker is unavailable for this Channel",
            failed=true,
            progress~,
          )
          return
        }
        let outcome : Result[Unit, Error] = try {
          if execute(db, turn, agent) is Some(text) {
            finish_turn(db, queues, turn, text, progress~)
          } else {
            terminate_stopped(db, ticket, agents)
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
              finish_turn(db, queues, turn, reason, failed=true, progress~)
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
