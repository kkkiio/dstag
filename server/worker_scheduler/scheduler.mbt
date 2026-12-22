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
  queues : @jobs.Queues?
}

///|
/// The Worker reported a terminal failure which retrying cannot resolve.
pub(all) suberror WorkerStopped {
  WorkerStopped(String)
}

///|
/// A built-in Worker executes one delegated Input and returns its final text to the Router.
pub(open) trait Agent {
  async fn run(Self, Turn) -> String
}

///|
async fn prepare(
  db : @database.DB,
  ticket : Int64,
  files : &@files.FileStore?,
  queues : @jobs.Queues,
) -> Turn? {
  db.with_transaction(tx => {
    let lookup =
      #|SELECT a.id,t.title,m.scope,a.agent_session_id,t.channel_id,
      #| COALESCE(c.config->>'purpose',''),a.worker_name,
      #| EXISTS(SELECT FROM channel_worker_grants g WHERE g.channel_id=t.channel_id AND g.worker_name=a.worker_name AND g.enabled AND (g.snapshot - 'type') = (a.worker_snapshot - 'type'))
      #|FROM tickets t JOIN mandates m ON m.id=t.mandate_id
      #|JOIN channels c ON c.id=t.channel_id
      #|JOIN assignments a ON a.ticket_id=t.id
      #|WHERE t.id=$1 AND t.status='open' AND a.state IN ('pending','running')
      #|FOR UPDATE OF t,a
    guard tx.query_opt(lookup, params=[ticket]) is Some(row) else {
      return None
    }
    let assignment : Int64 = row.get(0)
    let pending =
      #|SELECT i.id,json_build_object(
      #| 'id',i.id::text,'kind',i.kind,'context',i.is_context,
      #| 'owned',COALESCE((SELECT d.owned AND d.released_at IS NULL FROM trigger_dispositions d WHERE d.input_id=i.id LIMIT 1),false),
      #| 'state',CASE WHEN i.failed_at IS NOT NULL THEN 'failed' WHEN i.acted_at IS NOT NULL THEN 'acted' WHEN i.read_at IS NOT NULL THEN 'read' WHEN i.claimed_at IS NOT NULL THEN 'claimed' ELSE 'queued' END,
      #| 'trigger_id',i.trigger_id::text,
      #| 'thread_id',(SELECT tt.thread_id::text FROM trigger_threads tt WHERE tt.trigger_id=i.trigger_id AND tt.is_primary LIMIT 1),
      #| 'content_ref','input:'||i.id,
      #| 'text',COALESCE(tr.content_snapshot,i.note,i.payload::text),
      #| 'attachments',COALESCE((
      #|   SELECT json_agg(json_build_object('id',a.id,'name',a.name,'content_type',a.content_type,'size',a.size) ORDER BY a.created_at,a.id)
      #|   FROM dschat_attachments a
      #|   WHERE a.message_id=CASE WHEN tr.meta->>'message_id' ~ '^[0-9]+$' THEN (tr.meta->>'message_id')::bigint END
      #| ),'[]'::json)),
      #| CASE WHEN tr.meta->>'message_id' ~ '^[0-9]+$' THEN (tr.meta->>'message_id')::bigint END
      #|FROM inputs i LEFT JOIN triggers tr ON tr.id=i.trigger_id
      #|WHERE i.ticket_id=$1 AND i.failed_at IS NULL AND i.delivered_at IS NULL
      #| ORDER BY i.created_at,i.id LIMIT 1
    let rows = tx.query_all(pending, params=[ticket])
    guard !rows.is_empty() else { return None }
    let input_id : Int64 = rows[0].get(0)
    let message_id : Int64? = rows[0].get(2)
    let images : Array[@attachments.ImageData] = match files {
      Some(store) =>
        match message_id {
          Some(id) => @attachments.load_base64(tx, store, [id])
          None => []
        }
      None => []
    }
    let session : Int64 = match (row.get(3) : Int64?) {
      Some(id) => id
      None => {
        let create =
          #|INSERT INTO agent_sessions(channel_id,role,alias)
          #|VALUES ($1,'worker','worker-'||gen_random_uuid()) RETURNING id
        tx.query_one(create, params=[(row.get(4) : Int64)]).get(0)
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
    ignore(
      tx.execute(
        "UPDATE inputs SET claimed_at=COALESCE(claimed_at,now()),claimed_by_assignment_id=$2 WHERE id=$1",
        params=[input_id, assignment],
      ),
    )
    Some({
      session,
      assignment,
      channel: row.get(4),
      worker_name: row.get(6),
      enabled: row.get(7),
      title: row.get(1),
      purpose: row.get(5),
      scope: row.get(2),
      ids: rows.map(r => r.get(0)),
      inputs: rows.map(r => r.get(1)),
      images,
      queues: Some(queues),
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
    let update =
      #|UPDATE assignments SET idle_at=now(),
      #| delivered_at=CASE WHEN $2 THEN delivered_at ELSE now() END,
      #| delivery_error=CASE WHEN $2 THEN $3::text END,delivery_failed_at=CASE WHEN $2 THEN now() END
      #|WHERE id=$1 AND state='running' RETURNING agent_session_id,ticket_id
    guard tx.query_opt(update, params=[turn.assignment, failed, text])
      is Some(row) else {
      return
    }
    let session : Int64 = row.get(0)
    let ticket : Int64 = row.get(1)
    let outcome =
      #|WITH delivered AS (
      #| UPDATE inputs SET delivered_to_assignment_id=$1,delivered_at=CASE WHEN NOT $4 THEN COALESCE(delivered_at,now()) ELSE delivered_at END,
      #| claimed_at=COALESCE(claimed_at,now()),claimed_by_assignment_id=COALESCE(claimed_by_assignment_id,$1),
      #| read_at=CASE WHEN NOT $4 THEN COALESCE(read_at,now()) ELSE read_at END,
      #| acted_at=CASE WHEN NOT $4 THEN now() ELSE acted_at END,
      #| outcome=CASE WHEN $4 THEN 'failed' WHEN EXISTS(SELECT 1 FROM trigger_dispositions d WHERE d.input_id=inputs.id AND d.handed_back_at IS NOT NULL) THEN 'handed_back' ELSE 'completed' END,
      #| failed_at=CASE WHEN $4 THEN now() END
      #| WHERE ticket_id=$2 AND id=$3 AND (delivered_at IS NULL OR delivered_to_assignment_id=$1) AND failed_at IS NULL
      #| RETURNING id,trigger_id
      #|)
      #|INSERT INTO triggers(channel_id,kind,assignment_id,request_trigger_id,alias,occurred_at,content_snapshot,available_at)
      #|SELECT t.channel_id,CASE WHEN $4 THEN 'worker_failed' ELSE 'worker_response' END,
      #| $1,d.trigger_id,'worker-input-'||d.id,now(),$5,now()
      #|FROM tickets t CROSS JOIN delivered d WHERE t.id=$2 RETURNING channel_id
    let channel : Int64 = tx
      .query_one(outcome, params=[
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
      .get(0)
    ignore(
      tx.execute(
        "UPDATE agent_sessions SET status=$2,updated_at=now() WHERE id=$1",
        params=[session, if failed { "waiting" } else { "idle" }],
      ),
    )
    ignore(@jobs.evaluate.enqueue(queues.tasks, tx, args=channel))
    let pending =
      #|SELECT EXISTS(SELECT 1 FROM inputs WHERE ticket_id=$1 AND failed_at IS NULL AND delivered_at IS NULL)
    if (tx.query_one(pending, params=[ticket]).get(0) : Bool) {
      ignore(
        @jobs.dispatch.enqueue(
          queues.tasks,
          tx,
          args=ticket,
          queue_name=@jobs.worker_queue(turn.worker_name),
        ),
      )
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
/// Run one delegated Input and atomically notify the Router of its outcome.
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
        guard prepare(db, ticket, files, queues) is Some(turn) else { return }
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
