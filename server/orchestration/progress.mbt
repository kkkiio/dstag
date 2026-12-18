///|
/// Neutral progress vocabulary surfaced to presentation sinks. `Working`
/// means authorized work is in flight; the other values are terminal for
/// one request.
pub(all) enum Progress {
  Working
  Complete
  Failed
  Stopped
}

///|
/// The chat-facing target derived from one Trigger: the Source message
/// locator recorded in its meta and the external key of its primary
/// Thread. Both stay opaque to dstag; the presentation sink interprets
/// them. A Worker outcome carries no message of its own and resolves to
/// its request Trigger's Thread so progress lands on the originating root
/// message.
pub(all) struct EvalTarget {
  message : String?
  thread : String?
  addressed : Bool
}

///|
/// The end-of-Eval disposition of one Trigger. `succeeded` drives the
/// agent's presence reaction and `None` only clears it; `state` updates the
/// request's progress and `None` keeps the previous state; `closed` marks
/// the Eval as finished, which ends the typing indicator even without a
/// Decision.
pub(all) struct EvalOutcome {
  target : EvalTarget
  succeeded : Bool?
  state : Progress?
  closed : Bool
}

///|
/// Best-effort presentation hooks fired by dstag workers around Eval and
/// Input delivery. Implementations must tolerate duplicate and out-of-order
/// calls and must never fail the caller's own work.
pub(open) trait ProgressSink {
  async fn eval_started(Self, @database.DB, Int64, String, Array[EvalTarget]) -> Unit
  async fn eval_decided(Self, @database.DB, Int64, String, Array[EvalOutcome]) -> Unit
  async fn input_failed(Self, @database.DB, Int64, Array[String]) -> Unit
}

///|
/// Resolves the presentation target of one Trigger. The Thread follows the
/// request Trigger, so Worker outcomes land on their originating Thread.
/// Returns `None` when the Trigger no longer exists.
pub async fn eval_target(db : @database.DB, trigger : Int64) -> EvalTarget? {
  let sql =
    #|SELECT t.meta->>'message_id',th.external_key,t.addressed IS NOT NULL
    #|FROM triggers t
    #|LEFT JOIN trigger_threads tt ON tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary
    #|LEFT JOIN threads th ON th.id=tt.thread_id
    #|WHERE t.id=$1
  guard db.query_opt(sql, params=[trigger]) is Some(row) else { return None }
  let message : String? = row.get(0)
  let thread : String? = row.get(1)
  Some({ message, thread, addressed: row.get(2), })
}

///|
/// Maps one Decision kind to the progress state it implies for the decided
/// Trigger. Human-level ignores and muting carry no state; a Worker-outcome
/// ignore resolves its request as complete.
pub fn decision_state(kind : String, human~ : Bool) -> Progress? {
  match kind {
    "reply" => Some(Complete)
    "stop" => Some(Stopped)
    "unavailable" => Some(Failed)
    "accept" | "attach" => Some(Working)
    "ignore" => if human { None } else { Some(Complete) }
    _ => None
  }
}

///|
/// The presence dstag currently owes one Channel: the Source thread keys
/// whose active Eval is still working an addressed Trigger without a
/// Decision, and the message locators of every human Trigger frozen into
/// an active Eval.
pub(all) struct ActivePresence {
  threads : Array[String]
  messages : Array[String]
}

///|
/// Returns the presence dstag currently owes one Channel. Evals of a
/// Channel with the Router disabled never count, so a stalled Eval cannot
/// pin an indicator forever. Raises only when the query fails.
pub async fn active_presence(
  db : @database.DB,
  channel : Int64,
) -> ActivePresence {
  let threads =
    #|SELECT DISTINCT th.external_key
    #|FROM threads th
    #|JOIN sources s ON s.id=th.source_id AND s.channel_id=$1
    #|JOIN channels c ON c.id=s.channel_id
    #|JOIN trigger_threads tt ON tt.thread_id=th.id AND tt.is_primary
    #|JOIN triggers t ON t.id=tt.trigger_id
    #|JOIN eval_triggers et ON et.trigger_id=t.id AND et.requeued_at IS NULL
    #|JOIN evals e ON e.id=et.eval_id AND e.thread_id=th.id AND e.status='active'
    #|WHERE t.is_human AND t.addressed IS NOT NULL
    #|AND COALESCE((c.config->>'router_enabled')::boolean,true)
    #|AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.primary_trigger_id=t.id)
  let messages =
    #|SELECT t.meta->>'message_id'
    #|FROM triggers t
    #|JOIN channels c ON c.id=t.channel_id AND c.id=$1
    #|JOIN eval_triggers et ON et.trigger_id=t.id AND et.requeued_at IS NULL
    #|JOIN evals e ON e.id=et.eval_id AND e.status='active'
    #|WHERE t.is_human AND COALESCE((c.config->>'router_enabled')::boolean,true)
    #|AND t.meta->>'message_id' IS NOT NULL
  {
    threads: db
    .query_all(threads, params=[channel])
    .map(row => (row.get(0) : String)),
    messages: db
    .query_all(messages, params=[channel])
    .map(row => (row.get(0) : String)),
  }
}
