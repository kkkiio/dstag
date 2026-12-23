///|
/// Result of releasing a Worker-owned follow-up for Router assessment.
///
/// `already` is true when the same Input was handed back before.
/// `eval_queued` is true when no Ticket still owns the Trigger after release.
pub(all) struct HandbackResult {
  input_id : Int64
  ticket_id : Int64
  trigger_id : Int64
  already : Bool
  eval_queued : Bool
  remaining_owners : Int32
}

///|
/// Releases one Ticket-owned human follow-up and returns it to Eval when no owner remains.
///
/// `assignment_id` must be the active Assignment of the owning Ticket.
/// `input_id` must be an Input owned by that Ticket and claimed by the Assignment.
/// `reason` is required and stored on the handback disposition.
/// Repeating the same handback returns the original release with `already` set.
pub async fn handback(
  db : @database.DB,
  assignment_id~ : Int64,
  input_id~ : Int64,
  reason~ : String,
  queues~ : @jobs.Queues? = None,
) -> HandbackResult {
  guard !reason.trim().is_empty() else { raise InvalidInput("reason") }
  db.with_transaction(tx => {
    let lookup =
      #|SELECT d.id,d.ticket_id,d.trigger_id,d.handed_back_at IS NOT NULL,
      #| i.claimed_by_assignment_id,i.delivered_to_assignment_id
      #|FROM inputs i
      #|JOIN assignments a ON a.id=$1 AND a.ticket_id=i.ticket_id
      #|JOIN trigger_dispositions d ON d.input_id=i.id AND d.ticket_id=i.ticket_id
      #|WHERE i.id=$2 AND i.is_human AND d.owned
      #|FOR UPDATE OF i,d
    guard tx.query_opt(lookup, params=[assignment_id, input_id]) is Some(row) else {
      raise InvalidInput(
        "Only Ticket-owned human follow-ups can be handed back",
      )
    }
    let disposition : Int64 = row.get(0)
    let ticket_id : Int64 = row.get(1)
    let trigger_id : Int64 = row.get(2)
    ignore(
      tx.query_one("SELECT id FROM triggers WHERE id=$1 FOR UPDATE", params=[
        trigger_id,
      ]),
    )
    let handed_back : Bool = row.get(3)
    let claimed : Int64? = row.get(4)
    let delivered : Int64? = row.get(5)
    let assigned = match claimed {
      Some(id) => id == assignment_id
      None =>
        match delivered {
          Some(id) => id == assignment_id
          None => false
        }
    }
    guard assigned else {
      raise InvalidInput("The Input has not been delivered to this Assignment")
    }
    if handed_back {
      let count =
        #|SELECT count(*)::int FROM trigger_dispositions
        #|WHERE trigger_id=$1 AND owned AND released_at IS NULL
      let remaining : Int32 = tx.query_one(count, params=[trigger_id]).get(0)
      return {
        input_id,
        ticket_id,
        trigger_id,
        already: true,
        eval_queued: remaining == 0,
        remaining_owners: remaining,
      }
    }
    ignore(
      tx.execute(
        "UPDATE trigger_dispositions SET released_at=COALESCE(released_at,now()),handed_back_at=now(),handback_reason=$2 WHERE id=$1",
        params=[disposition, reason.trim()],
      ),
    )
    ignore(
      tx.execute(
        "UPDATE router_notices SET handled_at=now() WHERE trigger_id=$1 AND ticket_id=$2 AND handled_at IS NULL",
        params=[trigger_id, ticket_id],
      ),
    )
    let count =
      #|SELECT count(*)::int FROM trigger_dispositions
      #|WHERE trigger_id=$1 AND owned AND released_at IS NULL
    let remaining : Int32 = tx.query_one(count, params=[trigger_id]).get(0)
    let eval_queued = remaining == 0
    if eval_queued {
      ignore(
        tx.execute(
          "UPDATE triggers SET available_at=now() WHERE id=$1 AND kind='source_event'",
          params=[trigger_id],
        ),
      )
      if queues is Some(q) {
        let channel : Int64 = tx
          .query_one("SELECT channel_id FROM triggers WHERE id=$1", params=[
            trigger_id,
          ])
          .get(0)
        ignore(@jobs.evaluate.enqueue(q.tasks, tx, args=channel))
      }
    }
    {
      input_id,
      ticket_id,
      trigger_id,
      already: false,
      eval_queued,
      remaining_owners: remaining,
    }
  })
}

///|
async fn release_ticket_ownership(
  tx : @database.Transaction,
  ticket_id : Int64,
  exclude_trigger : Int64?,
) -> Bool {
  let release_sql =
    #|UPDATE trigger_dispositions SET released_at=now()
    #|WHERE ticket_id=$1 AND owned AND released_at IS NULL
    #|RETURNING trigger_id
  let released = tx.query_all(release_sql, params=[ticket_id])
  let mut requeued = false
  for row in released {
    let trigger_id : Int64 = row.get(0)
    if exclude_trigger is Some(excluded) && trigger_id == excluded {
      continue
    }
    ignore(
      tx.query_one("SELECT id FROM triggers WHERE id=$1 FOR UPDATE", params=[
        trigger_id,
      ]),
    )
    ignore(
      tx.execute(
        "UPDATE router_notices SET handled_at=now() WHERE trigger_id=$1 AND ticket_id=$2 AND handled_at IS NULL",
        params=[trigger_id, ticket_id],
      ),
    )
    let pending_query =
      #|SELECT EXISTS(
      #| SELECT 1 FROM trigger_dispositions d JOIN inputs i ON i.id=d.input_id
      #| WHERE d.ticket_id=$1 AND d.trigger_id=$2
      #| AND i.acted_at IS NULL AND i.failed_at IS NULL)
    let pending : Bool = tx
      .query_one(pending_query, params=[ticket_id, trigger_id])
      .get(0)
    if !pending {
      continue
    }
    let remaining : Int32 = tx
      .query_one(
        "SELECT count(*)::int FROM trigger_dispositions WHERE trigger_id=$1 AND owned AND released_at IS NULL",
        params=[trigger_id],
      )
      .get(0)
    if remaining == 0 {
      ignore(
        tx.execute(
          "UPDATE triggers SET available_at=now() WHERE id=$1 AND kind='source_event' AND available_at IS NULL",
          params=[trigger_id],
        ),
      )
      requeued = true
    }
  }
  requeued
}

///|
/// A Router notice that a human follow-up is owned by a Ticket and not in Eval.
pub(all) struct Notice {
  id : Int64
  channel_id : Int64
  trigger_id : Int64
  ticket_id : Int64
  thread_id : Int64
  ticket_title : String
  ticket_scope : String
  actor : String?
  content : String
  occurred_at : String
}

///|
/// Returns the earliest unhandled ownership notice in `channel` whose Ticket
/// still owns its Trigger.
///
/// The caller must invoke `finish_notice` after the Router turn completes.
/// Notices whose ownership was released, for example by a handback or a stop,
/// are skipped. Missing notices return None; database failures raise.
pub async fn next_notice(db : @database.DB, channel : Int64) -> Notice? {
  let sql =
    #|SELECT n.id,n.channel_id,n.trigger_id,n.ticket_id,tt.thread_id,
    #| k.title,m.scope,t.actor,t.content_snapshot,t.occurred_at::text
    #|FROM router_notices n
    #|JOIN triggers t ON t.id=n.trigger_id
    #|JOIN trigger_threads tt ON tt.trigger_id=t.id AND tt.is_primary
    #|JOIN tickets k ON k.id=n.ticket_id
    #|JOIN mandates m ON m.id=k.mandate_id
    #|WHERE n.channel_id=$1 AND n.handled_at IS NULL
    #|AND EXISTS (SELECT 1 FROM trigger_dispositions d
    #| WHERE d.trigger_id=n.trigger_id AND d.ticket_id=n.ticket_id
    #| AND d.owned AND d.released_at IS NULL)
    #|ORDER BY n.created_at,n.id LIMIT 1
  match db.query_opt(sql, params=[channel]) {
    Some(row) =>
      Some({
        id: row.get(0),
        channel_id: row.get(1),
        trigger_id: row.get(2),
        ticket_id: row.get(3),
        thread_id: row.get(4),
        ticket_title: row.get(5),
        ticket_scope: row.get(6),
        actor: row.get(7),
        content: row.get(8),
        occurred_at: row.get(9),
      })
    None => None
  }
}

///|
/// Marks one ownership notice handled under the active Router session.
///
/// A stale or inactive Router raises `InactiveRouter`.
pub async fn finish_notice(
  db : @database.DB,
  router : Router,
  id : Int64,
) -> Unit {
  db.with_transaction(tx => {
    lock_router(tx, router)
    let sql =
      #|UPDATE router_notices SET handled_at=now()
      #|WHERE id=$1 AND channel_id=$2 AND handled_at IS NULL
    ignore(tx.execute(sql, params=[id, router.channel_id]))
  })
}

///|
/// Stops an owned Ticket at a person's request and records the stop Decision.
///
/// `notice_id` must belong to the active Channel; `reason` is the user-facing
/// confirmation. The Ticket and its active Assignments end atomically, and a
/// reply is queued on the originating Thread.

///|
/// Stop every open Ticket that owns one human follow-up Notice, at the
/// person's request. One stop Decision is recorded for the Trigger; each stopped
/// Ticket's Assignments end, its remaining ownership is released with its
/// Trigger-dependent notices marked handled, and one confirmation reply is
/// queued. A stale Notice, bot Trigger, or already-ended Ticket refuses.
pub async fn stop_owned(
  db : @database.DB,
  router : Router,
  policy_version~ : String,
  notice_id~ : Int64,
  reason~ : String,
) -> RouteResult {
  guard !reason.trim().is_empty() else { raise InvalidInput("reason") }
  db.with_transaction(tx => {
    lock_router(tx, router)
    let lookup =
      #|SELECT n.ticket_id,n.trigger_id,tt.thread_id,tr.is_human
      #|FROM router_notices n JOIN triggers tr ON tr.id=n.trigger_id
      #|JOIN trigger_threads tt ON tt.trigger_id=tr.id AND tt.is_primary
      #|WHERE n.id=$1 AND n.channel_id=$2 AND n.handled_at IS NULL
      #|FOR UPDATE OF n,tr
    guard tx.query_opt(lookup, params=[notice_id, router.channel_id])
      is Some(row) else {
      raise InactiveEval
    }
    let ticket : Int64 = row.get(0)
    let trigger : Int64 = row.get(1)
    let thread : Int64 = row.get(2)
    let human : Bool = row.get(3)
    guard human else { raise AssessmentRequired }
    guard tx.query_opt(
        "SELECT id FROM tickets WHERE id=$1 AND channel_id=$2 AND status='open' FOR UPDATE",
        params=[ticket, router.channel_id],
      )
      is Some(_) else {
      raise InactiveTicket
    }
    let eval_insert =
      #|INSERT INTO evals(channel_id,thread_id,router_session_id,status,policy_version,completed_at)
      #|VALUES($1,$2,$3,'completed',$4,now()) RETURNING id
    let eval : Int64 = tx
      .query_one(eval_insert, params=[
        router.channel_id,
        thread,
        router.session_id,
        policy_version,
      ])
      .get(0)
    ignore(
      tx.execute(
        "INSERT INTO eval_triggers(eval_id,trigger_id) VALUES($1,$2)",
        params=[eval, trigger],
      ),
    )
    let decision_insert =
      #|INSERT INTO decisions(eval_id,primary_trigger_id,thread_id,kind,strength,policy_version,reason,audit)
      #|VALUES($1,$2,$3,'stop','explicit',$4,jsonb_build_array($5::text),jsonb_build_object('ticket_id',$6::bigint))
      #|RETURNING id
    let decision : Int64 = tx
      .query_one(decision_insert, params=[
        eval, trigger, thread, policy_version, reason, ticket,
      ])
      .get(0)
    ignore(
      tx.execute(
        "INSERT INTO decision_triggers(decision_id,trigger_id) VALUES($1,$2)",
        params=[decision, trigger],
      ),
    )
    let stopped_sql =
      #|UPDATE tickets t SET status='ended',ended_at=now(),ended_by='human',outcome='stopped',end_reason=$3,updated_at=now()
      #|FROM trigger_dispositions d
      #|WHERE d.trigger_id=$1 AND d.ticket_id=t.id AND d.owned AND d.released_at IS NULL
      #|AND t.channel_id=$2 AND t.status='open'
      #|RETURNING t.id
    let stopped = tx.query_all(stopped_sql, params=[
      trigger,
      router.channel_id,
      reason,
    ])
    guard !stopped.is_empty() else { raise InactiveTicket }
    for row in stopped {
      let owner : Int64 = row.get(0)
      ignore(
        tx.execute(
          "UPDATE assignments SET state='ended',ended_at=now(),ended_reason='ticket_stopped' WHERE ticket_id=$1 AND state IN ('pending','running')",
          params=[owner],
        ),
      )
      ignore(release_ticket_ownership(tx, owner, Some(trigger)))
      ignore(
        tx.execute(
          "UPDATE router_notices SET handled_at=now() WHERE trigger_id=$1 AND ticket_id=$2",
          params=[trigger, owner],
        ),
      )
    }
    enqueue_reply(tx, router, thread, trigger, Some(ticket), "reply", reason)
    ignore(
      tx.execute("UPDATE triggers SET available_at=NULL WHERE id=$1", params=[
        trigger,
      ]),
    )
    { decision_id: decision, ticket_id: Some(ticket), assignment_id: None, }
  })
}
