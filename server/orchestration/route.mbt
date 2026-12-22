///|
pub(all) enum RouteAction {
  Accept(title~ : String, acknowledgement~ : String?)
  Attach(ticket_id~ : Int64)
  Ignore(reason~ : String)
  Stop(ticket_id~ : Int64, reason~ : String)
  Reply(text~ : String)
  Mute(seconds~ : Int32)
}

///|
pub(all) struct RouteResult {
  decision_id : Int64
  ticket_id : Int64?
  assignment_id : Int64?
}

///|
fn validate_action(
  action : RouteAction,
  explicit : Bool,
  human : Bool,
  internal : Bool,
) -> (String, String?, Int64?) raise OrchestrationError {
  match action {
    Accept(title~, acknowledgement~) => {
      guard explicit else { raise AssessmentRequired }
      require_text(title, "title")
      if acknowledgement is Some(text) {
        require_text(text, "acknowledgement")
      }
      ("accept", None, None)
    }
    Attach(ticket_id~) => {
      guard human else { raise AssessmentRequired }
      ("attach", None, Some(ticket_id))
    }
    Stop(ticket_id~, reason~) => {
      guard explicit else { raise AssessmentRequired }
      require_text(reason, "reason")
      ("stop", Some(reason), Some(ticket_id))
    }
    Reply(text~) => {
      guard human || internal else { raise AssessmentRequired }
      require_text(text, "reply")
      ("reply", None, None)
    }
    Ignore(reason~) => {
      require_text(reason, "reason")
      ("ignore", Some(reason), None)
    }
    Mute(seconds~) => {
      guard !explicit && !internal && seconds > 0 && seconds <= 86400 else {
        raise InvalidInput("mute duration or target")
      }
      ("mute", Some(seconds.to_string()), None)
    }
  }
}

///|
/// Commit an action for one frozen Trigger. Supporting evidence must belong to
/// the same Eval and grants no authority. A repeated primary Trigger is rejected.
/// Only an explicit human request can start or stop work. An unaddressed
/// human follow-up can continue an open Ticket linked to the same Thread.
pub async fn route(
  db : @database.DB,
  router : Router,
  eval_id~ : Int64,
  trigger_id~ : Int64,
  action : RouteAction,
  worker_name~ : String? = None,
  evidence~ : Array[Int64] = [],
  queues~ : @jobs.Queues? = None,
) -> RouteResult {
  db.with_transaction(tx => {
    lock_eval(tx, router, eval_id)
    let lookup =
      #|SELECT tt.thread_id,t.is_human,t.is_human AND t.addressed IS NOT NULL,
      #| a.ticket_id,coalesce(t.request_trigger_id,t.id)
      #|FROM eval_triggers et JOIN triggers t ON t.id=et.trigger_id
      #|LEFT JOIN assignments a ON a.id=t.assignment_id
      #|LEFT JOIN trigger_threads tt ON tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary
      #|WHERE et.eval_id=$1 AND t.id=$2 AND t.channel_id=$3 AND et.requeued_at IS NULL
      #|AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.primary_trigger_id=t.id)
    guard tx.query_opt(lookup, params=[eval_id, trigger_id, router.channel_id])
      is Some(row) else {
      raise InactiveEval
    }
    let thread : Int64? = row.get(0)
    let explicit : Bool = row.get(2)
    let worker_ticket : Int64? = row.get(3)
    let request : Int64 = row.get(4)
    let (kind, reason, target) = validate_action(
      action,
      explicit,
      row.get(1),
      worker_ticket is Some(_),
    )
    if !(action is Ignore(_)) {
      guard thread is Some(id) else { raise InactiveThread }
      lock_thread(tx, router, id)
    }
    let record =
      #|INSERT INTO decisions(eval_id,primary_trigger_id,thread_id,kind,strength,policy_version,reason,audit)
      #|SELECT id,$2,$3,$4,$5,policy_version,
      #| CASE WHEN $6::text IS NULL THEN '[]'::jsonb ELSE jsonb_build_array($6::text) END,
      #| jsonb_strip_nulls(jsonb_build_object('ticket_id',$7::bigint))
      #|FROM evals WHERE id=$1 RETURNING id
    let decision_id : Int64 = tx
      .query_one(record, params=[
        eval_id,
        trigger_id,
        thread,
        kind,
        if explicit {
          "explicit"
        } else {
          "inferred"
        },
        reason,
        if target is Some(_) {
          target
        } else {
          worker_ticket
        },
      ])
      .get(0)
    let link =
      #|INSERT INTO decision_triggers(decision_id,trigger_id)
      #|SELECT $1,trigger_id FROM eval_triggers WHERE eval_id=$2 AND trigger_id=$3 AND requeued_at IS NULL
      #|ON CONFLICT DO NOTHING RETURNING trigger_id
    for id in [trigger_id, ..evidence] {
      guard tx.query_opt(link, params=[decision_id, eval_id, id]) is Some(_) else {
        raise InvalidInput("duplicate or unrelated evidence")
      }
    }
    let empty = RouteResult::{
      decision_id,
      ticket_id: None,
      assignment_id: None,
    }
    let result : RouteResult = match action {
      Ignore(_) => empty
      Mute(seconds~) => {
        ignore(
          tx.execute(
            "UPDATE threads SET muted_until=clock_timestamp()+make_interval(secs=>$2::int) WHERE id=$1",
            params=[thread, seconds],
          ),
        )
        let silence =
          #|UPDATE triggers t SET available_at=NULL FROM trigger_threads tt
          #|WHERE tt.thread_id=$1 AND tt.trigger_id=t.id AND tt.is_primary AND t.addressed IS NULL
          #|AND t.available_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM eval_triggers et WHERE et.trigger_id=t.id)
        ignore(tx.execute(silence, params=[thread]))
        empty
      }
      Reply(text~) => {
        if worker_ticket is Some(ticket) {
          guard tx.query_opt(
              "SELECT id FROM tickets WHERE id=$1 AND channel_id=$2 AND status='open' FOR SHARE",
              params=[ticket, router.channel_id],
            )
            is Some(_) else {
            raise InactiveTicket
          }
        }
        enqueue_reply(
          tx,
          router,
          thread.unwrap(),
          request,
          worker_ticket,
          "reply",
          text,
        )
        empty
      }
      Accept(title~, acknowledgement~) => {
        let (ticket, assignment) = accept(
          tx, router, decision_id, title, worker_name,
        )
        delegate(tx, ticket, decision_id, "origin")
        if acknowledgement is Some(text) {
          enqueue_reply(
            tx,
            router,
            thread.unwrap(),
            request,
            Some(ticket),
            "acknowledgement",
            text,
          )
        }
        {
          decision_id,
          ticket_id: Some(ticket),
          assignment_id: Some(assignment),
        }
      }
      Attach(ticket_id~) => {
        let lock =
          #|SELECT id FROM tickets WHERE id=$1 AND channel_id=$2 AND status='open'
          #|AND ($3 OR EXISTS(SELECT 1 FROM thread_subscriptions WHERE thread_id=$4 AND ticket_id=$1 AND dropped_at IS NULL))
          #|AND NOT EXISTS(SELECT 1 FROM trigger_dispositions d
          #| WHERE d.trigger_id=$5 AND d.ticket_id=$1 AND d.handed_back_at IS NOT NULL)
          #|FOR UPDATE
        guard tx.query_opt(lock, params=[
            ticket_id,
            router.channel_id,
            explicit,
            thread,
            trigger_id,
          ])
          is Some(_) else {
          raise InactiveTicket
        }
        delegate(tx, ticket_id, decision_id, "attached")
        { ..empty, ticket_id: Some(ticket_id), }
      }
      Stop(ticket_id~, reason~) => {
        let stop =
          #|UPDATE tickets SET status='ended',ended_at=now(),ended_by='human',outcome='stopped',end_reason=$3,updated_at=now()
          #|WHERE id=$1 AND channel_id=$2 AND status='open' RETURNING id
        guard tx.query_opt(stop, params=[ticket_id, router.channel_id, reason])
          is Some(_) else {
          raise InactiveTicket
        }
        ignore(
          tx.execute(
            "UPDATE assignments SET state='ended',ended_at=now(),ended_reason='ticket_stopped' WHERE ticket_id=$1 AND state IN ('pending','running')",
            params=[ticket_id],
          ),
        )
        let requeued = release_ticket_ownership(tx, ticket_id, Some(trigger_id))
        if requeued && queues is Some(q) {
          ignore(@jobs.evaluate.enqueue(q.tasks, tx, args=router.channel_id))
        }
        enqueue_reply(
          tx,
          router,
          thread.unwrap(),
          request,
          Some(ticket_id),
          "reply",
          reason,
        )
        { ..empty, ticket_id: Some(ticket_id), }
      }
    }
    if queues is Some(q) && result.ticket_id is Some(ticket) {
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
    result
  })
}

///|
async fn enqueue_reply(
  tx : @database.Transaction,
  router : Router,
  thread : Int64,
  request : Int64,
  ticket : Int64?,
  kind : String,
  text : String,
) -> Unit {
  let sql =
    #|INSERT INTO outbox_messages(thread_id,ticket_id,agent_session_id,in_reply_to_trigger_id,kind,content,target)
    #|SELECT th.id,$2,$3,$4,$5,$6,jsonb_build_object('source_id',s.id,'transport',s.type,'thread_key',th.external_key)
    #|FROM threads th JOIN sources s ON s.id=th.source_id WHERE th.id=$1 AND s.channel_id=$7 RETURNING id
  ignore(
    tx.query_one(sql, params=[
      thread,
      ticket,
      router.session_id,
      request,
      kind,
      text,
      router.channel_id,
    ]),
  )
}
