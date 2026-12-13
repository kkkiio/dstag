///|
pub(all) enum RouteAction {
  Accept(title~ : String, acknowledgement~ : String?)
  Attach(ticket_id~ : Int64)
  Ignore(reason~ : String)
  Stop(ticket_id~ : Int64, reason~ : String)
  Reply(text~ : String)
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
) -> (String, String?, Int64?) raise OrchestrationError {
  guard explicit || action is Ignore(_) else { raise AssessmentRequired }
  match action {
    Accept(title~, acknowledgement~) => {
      require_text(title, "title")
      if acknowledgement is Some(text) {
        require_text(text, "acknowledgement")
      }
      ("accept", None, None)
    }
    Reply(text~) => {
      require_text(text, "reply")
      ("reply", None, None)
    }
    Attach(ticket_id~) => ("attach", None, Some(ticket_id))
    Ignore(reason~) => {
      require_text(reason, "reason")
      ("ignore", Some(reason), None)
    }
    Stop(ticket_id~, reason~) => {
      require_text(reason, "reason")
      ("stop", Some(reason), Some(ticket_id))
    }
  }
}

///|
/// Commits one Decision and its effects atomically for a live Eval owned by
/// `router`. Repeated decisions fail with InactiveEval. Inferred work requires
/// separate assessment and can only be ignored through this entry point.
pub async fn route(
  db : @database.DB,
  router : Router,
  eval_id~ : Int64,
  action : RouteAction,
  queues~ : @jobs.Queues? = None,
) -> RouteResult {
  db.with_transaction(tx => {
    lock_router(tx, router)
    let lookup = "SELECT thread_id FROM evals WHERE id = $1 AND router_session_id = $2"
    guard tx.query_opt(lookup, params=[eval_id, router.session_id]) is Some(row) else {
      raise InactiveEval
    }
    let thread_id : Int64 = row.get(0)
    ignore(lock_thread(tx, router, thread_id))
    let finish =
      #|UPDATE evals SET status = 'decided', completed_at = clock_timestamp()
      #|WHERE id = $1 AND router_session_id = $2 AND status = 'active'
      #|  AND (deadline IS NULL OR deadline > clock_timestamp())
      #|RETURNING strength = 'explicit'
    guard tx.query_opt(finish, params=[eval_id, router.session_id])
      is Some(eval) else {
      raise InactiveEval
    }
    let (kind, reason, target) = validate_action(action, eval.get(0))
    let record =
      #|INSERT INTO decisions (eval_id, thread_id, kind, strength, policy_version, reason, audit)
      #|SELECT id, thread_id, $2, strength, policy_version,
      #|       CASE WHEN $3::text IS NULL THEN '[]'::jsonb ELSE jsonb_build_array($3::text) END,
      #|       jsonb_strip_nulls(jsonb_build_object('ticket_id', $4::bigint))
      #|FROM evals WHERE id = $1 RETURNING id
    let decision_id : Int64 = tx
      .query_one(record, params=[eval_id, kind, reason, target])
      .get(0)
    let result : RouteResult = match action {
      Ignore(_) => { decision_id, ticket_id: None, assignment_id: None, }
      Reply(text~) => {
        enqueue_reply(tx, eval_id, None, "reply", text)
        { decision_id, ticket_id: None, assignment_id: None, }
      }
      Accept(title~, acknowledgement~) => {
        let (ticket_id, assignment_id) = accept(tx, router, decision_id, title)
        subscribe(tx, thread_id, ticket_id, eval_id)
        if acknowledgement is Some(text) {
          enqueue_reply(tx, eval_id, Some(ticket_id), "acknowledgement", text)
        }
        {
          decision_id,
          ticket_id: Some(ticket_id),
          assignment_id: Some(assignment_id),
        }
      }
      Attach(ticket_id~) => {
        let lock = "SELECT id FROM tickets WHERE id = $1 AND channel_id = $2 AND status = 'open' FOR UPDATE"
        guard tx.query_opt(lock, params=[ticket_id, router.channel_id])
          is Some(_) else {
          raise InactiveTicket
        }
        subscribe(tx, thread_id, ticket_id, eval_id)
        { decision_id, ticket_id: Some(ticket_id), assignment_id: None, }
      }
      Stop(ticket_id~, reason~) => {
        let stop =
          #|UPDATE tickets SET status = 'ended', ended_at = now(), ended_by = 'human',
          #|  outcome = 'stopped', end_reason = $3, updated_at = now()
          #|WHERE id = $1 AND channel_id = $2 AND status = 'open' RETURNING id
        guard tx.query_opt(stop, params=[ticket_id, router.channel_id, reason])
          is Some(_) else {
          raise InactiveTicket
        }
        let end_attempt =
          #|UPDATE assignments SET state = 'ended', ended_at = now(), ended_reason = 'ticket_stopped'
          #|WHERE ticket_id = $1 AND state IN ('pending','running')
        ignore(tx.execute(end_attempt, params=[ticket_id]))
        { decision_id, ticket_id: Some(ticket_id), assignment_id: None, }
      }
    }
    if queues is Some(q) && result.ticket_id is Some(ticket) {
      ignore(@jobs.dispatch.enqueue(q.worker, tx, args=ticket))
    }
    result
  })
}

///|
async fn enqueue_reply(
  tx : @database.Transaction,
  eval_id : Int64,
  ticket : Int64?,
  kind : String,
  text : String,
) -> Unit {
  let sql =
    #|INSERT INTO outbox_messages(thread_id,ticket_id,agent_session_id,in_reply_to_trigger_id,kind,content,target)
    #|SELECT th.id,$2,e.router_session_id,e.primary_trigger_id,$3,$4,
    #| jsonb_build_object('source_id',s.id,'transport',s.type,'thread_key',th.external_key)
    #|FROM evals e JOIN threads th ON th.id=e.thread_id JOIN sources s ON s.id=th.source_id
    #|WHERE e.id=$1
  ignore(tx.execute(sql, params=[eval_id, ticket, kind, text]))
}
