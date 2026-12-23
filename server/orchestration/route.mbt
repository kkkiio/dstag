///|
pub(all) enum RouteAction {
  CreateTicket(title~ : String, brief~ : String?, acknowledgement~ : String?)
  Attach(ticket_id~ : Int64)
  Ignore(reason~ : String)
  Stop(ticket_id~ : Int64, reason~ : String)
  Reply(text~ : String)
  Mute(seconds~ : Int32)
}

///|
pub(all) struct RouteResult {
  ticket_id : Int64?
  assignment_id : Int64?
}

///|
async fn enqueue_reply(
  tx : @database.Transaction,
  servant : Servant,
  thread_id : Int64,
  request_event_id : Int64,
  ticket : Int64?,
  kind : String,
  text : String,
) -> Unit {
  let sql =
    #|INSERT INTO outbox_messages(thread_id,ticket_id,agent_session_id,in_reply_to_event_id,kind,content,target)
    #|SELECT th.id,$2,$3,$4,$5,$6,jsonb_build_object('source_id',s.id,'transport',s.type,'thread_key',th.external_key)
    #|FROM threads th JOIN sources s ON s.id=th.source_id WHERE th.id=$1 AND s.channel_id=$7
    #|ON CONFLICT (in_reply_to_event_id,kind) WHERE in_reply_to_event_id IS NOT NULL DO NOTHING
  ignore(
    tx.execute(sql, params=[
      thread_id,
      ticket,
      servant.session_id,
      request_event_id,
      kind,
      text,
      servant.channel_id,
    ]),
  )
}

///|
/// Commits one action for an Event in the current Servant batch.
/// Only an explicit human request can create or stop a Ticket.
pub async fn route(
  db : @database.DB,
  servant : Servant,
  thread_id~ : Int64,
  event_id~ : Int64,
  action : RouteAction,
  worker_name~ : String? = None,
  queues~ : @jobs.Queues? = None,
) -> RouteResult {
  db.with_transaction(tx => {
    lock_servant(tx, servant)
    let lookup =
      #|SELECT e.thread_id,e.channel_id,e.is_human,e.addressed,e.assignment_id
      #|FROM events e WHERE e.id=$1 AND e.channel_id=$2 AND e.thread_id=$3
    guard tx.query_opt(lookup, params=[event_id, servant.channel_id, thread_id])
      is Some(row) else {
      raise InvalidInput("event")
    }
    let human : Bool = row.get(2)
    let addressed : String? = row.get(3)
    let assignment : Int64? = row.get(4)
    let explicit = human && addressed is Some(_)
    let internal = assignment is Some(_)
    let worker_ticket : Int64? = match assignment {
      Some(id) =>
        match
          tx.query_opt("SELECT ticket_id FROM assignments WHERE id=$1", params=[
            id,
          ]) {
          Some(a) => Some(a.get(0))
          None => None
        }
      None => None
    }
    let empty : RouteResult = { ticket_id: None, assignment_id: None, }
    match action {
      Ignore(reason~) => {
        require_text(reason, "reason")
        empty
      }
      Mute(seconds~) => {
        guard !explicit && !internal && seconds > 0 && seconds <= 86400 else {
          raise InvalidInput("mute duration or target")
        }
        ignore(
          tx.execute(
            "UPDATE threads SET muted_until=clock_timestamp()+make_interval(secs=>$2::int) WHERE id=$1",
            params=[thread_id, seconds],
          ),
        )
        empty
      }
      Reply(text~) => {
        guard human || internal else { raise AssessmentRequired }
        require_text(text, "reply")
        enqueue_reply(
          tx, servant, thread_id, event_id, worker_ticket, "reply", text,
        )
        empty
      }
      CreateTicket(title~, brief~, acknowledgement~) => {
        guard explicit else { raise AssessmentRequired }
        require_text(title, "title")
        if acknowledgement is Some(text) {
          require_text(text, "acknowledgement")
        }
        let brief_text = match brief {
          Some(text) => text
          None => title
        }
        let (ticket, assignment, created) = accept(
          tx, servant, event_id, title, brief_text, worker_name,
        )
        if acknowledgement is Some(text) {
          enqueue_reply(
            tx,
            servant,
            thread_id,
            event_id,
            Some(ticket),
            "acknowledgement",
            text,
          )
        }
        if created && queues is Some(q) && assignment is Some(_) {
          let worker : String? = match
            tx.query_opt(
              "SELECT worker_name FROM assignments WHERE ticket_id=$1 ORDER BY id DESC LIMIT 1",
              params=[ticket],
            ) {
            Some(row) => Some(row.get(0))
            None => None
          }
          let queue_name = match worker {
            Some(name) => @jobs.worker_queue(name)
            None => @jobs.worker_fallback_queue
          }
          ignore(@jobs.dispatch.enqueue(q.tasks, tx, args=ticket, queue_name~))
        }
        { ticket_id: Some(ticket), assignment_id: assignment, }
      }
      Attach(ticket_id~) => {
        guard human && !internal else { raise AssessmentRequired }
        guard tx.query_opt(
            "SELECT id FROM tickets WHERE id=$1 AND channel_id=$2 AND status='open' FOR UPDATE",
            params=[ticket_id, servant.channel_id],
          )
          is Some(_) else {
          raise InactiveTicket
        }
        if tx.query_opt("SELECT id FROM tickets WHERE origin_event_id=$1", params=[
            event_id,
          ])
          is Some(_) {
          raise InvalidInput("event already has a Ticket")
        }
        let existing_link : Int64? = match
          tx.query_opt(
            "SELECT ticket_id FROM ticket_events WHERE event_id=$1",
            params=[event_id],
          ) {
          Some(row) => Some(row.get(0))
          None => None
        }
        if existing_link is Some(linked) {
          guard linked == ticket_id else {
            raise InvalidInput("event already attached")
          }
          let assignment : Int64? = match
            tx.query_opt(
              "SELECT id FROM assignments WHERE ticket_id=$1 ORDER BY id DESC LIMIT 1",
              params=[ticket_id],
            ) {
            Some(row) => Some(row.get(0))
            None => None
          }
          return { ticket_id: Some(ticket_id), assignment_id: assignment, }
        }
        ignore(
          tx.execute(
            "INSERT INTO ticket_events(ticket_id,event_id) VALUES($1,$2)",
            params=[ticket_id, event_id],
          ),
        )
        let active : Int64? = match
          tx.query_opt(
            "SELECT id FROM assignments WHERE ticket_id=$1 AND state IN ('pending','running') ORDER BY id DESC LIMIT 1",
            params=[ticket_id],
          ) {
          Some(row) => Some(row.get(0))
          None => None
        }
        let mut result_assignment = active
        if active is None {
          let create =
            #|INSERT INTO assignments(ticket_id,alias,worker_name,worker_snapshot)
            #|SELECT t.id,'assignment-'||t.id||'-'||(SELECT count(*)+1 FROM assignments WHERE ticket_id=t.id),
            #| g.worker_name,g.snapshot
            #|FROM tickets t JOIN channel_workers w ON w.channel_id=t.channel_id
            #|JOIN channel_worker_grants g ON g.channel_id=t.channel_id AND g.enabled
            #|WHERE t.id=$1
            #|AND g.worker_name=COALESCE((
            #|  SELECT worker_name FROM assignments WHERE ticket_id=$1 ORDER BY id DESC LIMIT 1
            #|),CASE WHEN cardinality(w.enabled)=1 THEN w.enabled[1] END)
            #|RETURNING id,worker_name
          let created = tx.query_opt(create, params=[ticket_id])
          guard created is Some(row) else {
            raise InvalidInput("Worker not enabled in this Channel")
          }
          let new_assignment : Int64 = row.get(0)
          let worker_name : String = row.get(1)
          result_assignment = Some(new_assignment)
          if queues is Some(q) {
            ignore(
              @jobs.dispatch.enqueue(
                q.tasks,
                tx,
                args=ticket_id,
                queue_name=@jobs.worker_queue(worker_name),
              ),
            )
          }
        }
        { ticket_id: Some(ticket_id), assignment_id: result_assignment, }
      }
      Stop(ticket_id~, reason~) => {
        guard explicit else { raise AssessmentRequired }
        require_text(reason, "reason")
        let stopped = tx.query_opt(
          (
            #|UPDATE tickets SET status='ended',ended_at=now(),ended_by='human',outcome='stopped',end_reason=$3,updated_at=now()
            #|WHERE id=$1 AND channel_id=$2 AND status='open' RETURNING id
          ),
          params=[ticket_id, servant.channel_id, reason],
        )
        if stopped is None {
          let existing = tx.query_opt(
            "SELECT status,outcome FROM tickets WHERE id=$1 AND channel_id=$2",
            params=[ticket_id, servant.channel_id],
          )
          guard existing is Some(row) &&
            (row.get(0) : String) == "ended" &&
            (row.get(1) : String?) == Some("stopped") else {
            raise InactiveTicket
          }
          return { ticket_id: Some(ticket_id), assignment_id: None, }
        }
        ignore(
          tx.execute(
            "UPDATE assignments SET state='ended',ended_at=now(),ended_reason='ticket_stopped' WHERE ticket_id=$1 AND state IN ('pending','running')",
            params=[ticket_id],
          ),
        )
        enqueue_reply(
          tx,
          servant,
          thread_id,
          event_id,
          Some(ticket_id),
          "reply",
          reason,
        )
        { ticket_id: Some(ticket_id), assignment_id: None, }
      }
    }
  })
}
