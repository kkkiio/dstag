///|
/// One authorized turn with the exact Input IDs used for delivery and recovery.
pub struct Turn {
  assignment : Int64
  title : String
  scope : String
  inputs : Array[Json]
  ids : Array[Int64]
  remote : String?
}

///|
/// An execution provider persists a new binding before sending its first prompt.
/// A resumed turn uses the same remote session. Only final user-facing text is returned.
pub(open) trait Agent {
  async fn run(Self, Turn, bind~ : async (String) -> Unit) -> String
  async fn terminate(Self, String) -> Unit
}

///|
async fn prepare(db : @database.DB, ticket : Int64) -> Turn? {
  db.with_transaction(tx => {
    let lookup =
      #|SELECT a.id,t.title,m.scope,s.state_snapshot->>'remote_id',a.agent_session_id,t.channel_id
      #|FROM tickets t JOIN mandates m ON m.id=t.mandate_id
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
      #| 'text',COALESCE(tr.content_snapshot,i.note,i.payload::text))
      #|FROM inputs i LEFT JOIN triggers tr ON tr.id=i.trigger_id
      #|WHERE i.ticket_id=$1 AND i.delivered_at IS NULL ORDER BY i.created_at,i.id LIMIT 32
    let rows = tx.query_all(pending, params=[ticket])
    guard !rows.is_empty() else { return None }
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
      #| report_state='progress',report_summary=NULL,reported_at=now(),idle_at=NULL
      #|WHERE id=$1
    ignore(tx.execute(start, params=[assignment, session]))
    ignore(
      tx.execute(
        "UPDATE agent_sessions SET status='running',updated_at=now() WHERE id=$1",
        params=[session],
      ),
    )
    Some({
      assignment,
      title: row.get(1),
      scope: row.get(2),
      remote: row.get(3),
      ids: rows.map(r => r.get(0)),
      inputs: rows.map(r => r.get(1)),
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
async fn report(
  db : @database.DB,
  queues : @jobs.Queues,
  turn : Turn,
  text : String,
) -> Unit {
  guard !text.trim().is_empty() else { fail("Empty worker report") }
  db.with_transaction(tx => {
    let update =
      #|UPDATE assignments SET report_state='ready',report_summary=$2,reported_at=now(),idle_at=now(),
      #| delivered_at=now(),delivery_error=NULL,delivery_failed_at=NULL
      #|WHERE id=$1 AND state='running' RETURNING agent_session_id,ticket_id
    guard tx.query_opt(update, params=[turn.assignment, text]) is Some(row) else {
      return
    }
    let session : Int64 = row.get(0)
    let ticket : Int64 = row.get(1)
    let deliver =
      #|UPDATE inputs SET delivered_at=now(),delivered_to_assignment_id=$1
      #|WHERE ticket_id=$2 AND id=ANY(string_to_array($3,',')::bigint[]) AND delivered_at IS NULL
    let delivered = tx.execute(deliver, params=[
      turn.assignment,
      ticket,
      turn.ids.map(id => id.to_string()).join(","),
    ])
    guard delivered.rows_affected == Some(turn.ids.length().to_int64()) else {
      fail("Input delivery changed")
    }
    ignore(
      tx.execute(
        "UPDATE agent_sessions SET status='idle',updated_at=now() WHERE id=$1",
        params=[session],
      ),
    )
    let reply =
      #|INSERT INTO outbox_messages(thread_id,ticket_id,agent_session_id,in_reply_to_trigger_id,kind,content,target)
      #|SELECT th.id,t.id,$2,i.trigger_id,'reply',$3,
      #| jsonb_build_object('source_id',s.id,'transport',s.type,'thread_key',th.external_key)
      #|FROM tickets t JOIN inputs i ON i.ticket_id=t.id AND i.id=$4
      #|LEFT JOIN trigger_threads tt ON tt.trigger_id=i.trigger_id AND tt.is_primary
      #|JOIN threads th ON th.id=COALESCE(tt.thread_id,t.origin_thread_id)
      #|JOIN sources s ON s.id=th.source_id AND s.channel_id=t.channel_id
      #|WHERE t.id=$1 AND t.status='open' RETURNING id
    ignore(
      tx.query_one(reply, params=[
        ticket,
        session,
        text,
        turn.ids.last().unwrap(),
      ]),
    )
    if tx.query_opt(
        "SELECT id FROM inputs WHERE ticket_id=$1 AND delivered_at IS NULL LIMIT 1",
        params=[ticket],
      )
      is Some(_) {
      ignore(@jobs.dispatch.enqueue(queues.worker, tx, args=ticket))
    }
  })
}

///|
async fn terminate_stopped(
  db : @database.DB,
  ticket : Int64,
  agent : &Agent,
) -> Unit {
  let sql =
    #|SELECT s.id,s.state_snapshot->>'remote_id' FROM assignments a
    #|JOIN agent_sessions s ON s.id=a.agent_session_id
    #|WHERE a.ticket_id=$1 AND a.state='ended' AND a.ended_reason='ticket_stopped'
    #|AND s.status <> 'ended'
  for row in db.query_all(sql, params=[ticket]) {
    if (row.get(1) : String?) is Some(remote) {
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
/// Drain pending Inputs in Ticket order and persist the worker report and reply
/// together. Retry a failed delivery using the existing AgentSession.
pub fn handler(
  db : @database.DB,
  queues : @jobs.Queues,
  agent : &Agent,
) -> @tasks.TaskHandler {
  @jobs.dispatch.bind((ctx, ticket) => {
    @jobs.serialized(db, -ticket, queues.worker, @jobs.dispatch, ticket, () => {
      terminate_stopped(db, ticket, agent)
      guard prepare(db, ticket) is Some(turn) else { return }
      let outcome : Result[Unit, Error] = try {
        if execute(db, turn, agent) is Some(text) {
          report(db, queues, turn, text)
        } else {
          terminate_stopped(db, ticket, agent)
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
          let failure =
            #|WITH failed AS (
            #| UPDATE assignments SET delivery_error=$2,delivery_failed_at=now(),
            #| report_state=CASE WHEN $3 THEN 'failed' ELSE 'waiting' END,reported_at=now()
            #| WHERE id=$1 AND state='running' RETURNING agent_session_id
            #|) UPDATE agent_sessions SET status='waiting',updated_at=now()
            #|WHERE id IN (SELECT agent_session_id FROM failed)
          ignore(
            db.execute(failure, params=[
              turn.assignment,
              e.to_string(),
              ctx.attempt >= ctx.task_result.max_attempts,
            ]),
          )
          raise e
        }
      }
    })
    Json::null()
  })
}
