///|
/// One Ticket that handed a Trigger back, with the Worker's reason.
pub(all) struct Handback {
  ticket_id : Int64
  reason : String
}

///|
/// One Thread subscription shown with a related Ticket.
pub(all) struct TicketSubscription {
  thread_id : Int64
  kind : String
}

///|
/// One Ticket subscribed to the Eval Thread, with its live subscriptions.
pub(all) struct EvalTicket {
  id : Int64
  title : String
  scope : String
  status : String
  outcome : String?
  subscriptions : Array[TicketSubscription]
}

///|
/// Routing facts for one Trigger of an Eval.
pub(all) struct TriggerFacts {
  trigger_id : Int64
  handed_back : Array[Handback]
  delivered_to : Array[Int64]
}

///|
/// The routing facts rendered beside an Eval: related Tickets and
/// per-Trigger delivery and handback state.
pub(all) struct EvalFacts {
  tickets : Array[EvalTicket]
  tickets_total : Int32
  triggers : Array[TriggerFacts]
}

///|
/// Load the routing facts for one frozen Eval.
///
/// - `db`: database with the Channel's Tickets and dispositions.
/// - `batch`: the frozen Eval.
/// - Returns: up to 8 Tickets subscribed to the Eval Thread, open first
///   then most recently updated, with `tickets_total` counting all related
///   Tickets; and per-Trigger lists of Tickets the Trigger was delivered to
///   and Tickets that handed it back with their reasons.
/// - Raises: database failures propagate.
pub async fn eval_facts(db : @database.DB, batch : Eval) -> EvalFacts {
  let related =
    #|WITH related AS (
    #| SELECT t.id,t.title,m.scope,t.status,t.outcome,t.updated_at,
    #|  count(*) OVER ()::int AS total
    #| FROM tickets t
    #| JOIN mandates m ON m.id=t.mandate_id
    #| JOIN thread_subscriptions sub ON sub.ticket_id=t.id AND sub.thread_id=$2 AND sub.dropped_at IS NULL
    #| WHERE t.channel_id=$1
    #| ORDER BY (t.status='open') DESC,t.updated_at DESC
    #| LIMIT 8)
    #|SELECT r.id,r.title,r.scope,r.status,r.outcome,r.total,s.thread_id,s.kind
    #|FROM related r
    #|LEFT JOIN thread_subscriptions s ON s.ticket_id=r.id AND s.dropped_at IS NULL
    #|ORDER BY (r.status='open') DESC,r.updated_at DESC,s.kind,s.thread_id
  let tickets : Array[EvalTicket] = []
  let mut total : Int32 = 0
  for row in db.query_all(related, params=[batch.channel_id, batch.thread_id]) {
    let id : Int64 = row.get(0)
    if tickets.is_empty() || tickets[tickets.length() - 1].id != id {
      total = row.get(5)
      tickets.push({
        id,
        title: row.get(1),
        scope: row.get(2),
        status: row.get(3),
        outcome: row.get(4),
        subscriptions: [],
      })
    }
    let thread_id : Int64? = row.get(6)
    let kind : String? = row.get(7)
    if thread_id is Some(thread) && kind is Some(name) {
      tickets[tickets.length() - 1].subscriptions.push({
        thread_id: thread,
        kind: name,
      })
    }
  }
  let facts : Array[TriggerFacts] = batch.triggers.map(trigger => {
    trigger_id: trigger.id,
    handed_back: [],
    delivered_to: [],
  })
  let dispositions =
    #|SELECT d.trigger_id,d.ticket_id,d.handback_reason,
    #| (d.handed_back_at IS NOT NULL) AS handed
    #|FROM eval_triggers et
    #|JOIN trigger_dispositions d ON d.trigger_id=et.trigger_id
    #|WHERE et.eval_id=$1 AND et.requeued_at IS NULL
    #|ORDER BY d.trigger_id,d.ticket_id
  for row in db.query_all(dispositions, params=[batch.id]) {
    let trigger_id : Int64 = row.get(0)
    let ticket_id : Int64 = row.get(1)
    let reason : String? = row.get(2)
    let handed : Bool = row.get(3)
    for i, fact in facts {
      if fact.trigger_id != trigger_id {
        continue
      }
      if !facts[i].delivered_to.contains(ticket_id) {
        facts[i].delivered_to.push(ticket_id)
      }
      if handed {
        facts[i].handed_back.push({
          ticket_id,
          reason: match reason {
            Some(text) => text
            None => ""
          },
        })
      }
    }
  }
  { tickets, tickets_total: total, triggers: facts, }
}
