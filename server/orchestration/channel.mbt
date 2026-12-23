///|
pub(all) suberror OrchestrationError {
  InvalidInput(String)
  InactiveThread
  InactiveRouter
  InactiveEval
  InactiveTicket
  AssessmentRequired
}

///|
fn require_text(
  value : String,
  field : String,
) -> Unit raise OrchestrationError {
  guard !value.trim().is_empty() else { raise InvalidInput(field) }
}

///|
/// A Channel and its Router AgentSession, rechecked at each business operation.
pub struct Router {
  channel_id : Int64
  session_id : Int64
}

///|
/// Returns the active Router for `channel_id`, creating an idle session if absent.
pub async fn ensure_router(db : @database.DB, channel_id : Int64) -> Router {
  let sql =
    #|INSERT INTO agent_sessions (channel_id, alias, role)
    #|VALUES ($1, 'router-' || gen_random_uuid(), 'router')
    #|ON CONFLICT (channel_id) WHERE role = 'router' AND status IN ('idle','running','waiting')
    #|DO UPDATE SET channel_id = EXCLUDED.channel_id
    #|RETURNING id
  { channel_id, session_id: db.query_one(sql, params=[channel_id]).get(0), }
}

///|
async fn lock_router(tx : @database.Transaction, router : Router) -> Unit {
  let sql =
    #|SELECT id FROM agent_sessions
    #|WHERE id = $1 AND channel_id = $2 AND role = 'router'
    #|  AND status IN ('idle','running','waiting') FOR SHARE
  guard tx.query_opt(sql, params=[router.session_id, router.channel_id])
    is Some(_) else {
    raise InactiveRouter
  }
}

///|
/// Replaces the active Router and transfers its unprocessed Eval in the caller's transaction.
/// Seed the returned session before committing. A stale Router aborts the replacement;
/// a stale or missing Eval aborts the transfer when `eval_id` is given. Ownership
/// notice turns pass `eval_id=None` because no Eval is being held.
pub async fn handoff_router(
  tx : @database.Transaction,
  router : Router,
  eval_id : Int64?,
  note : String,
) -> Router {
  let close =
    #|UPDATE agent_sessions SET status='ended',ended_at=now(),updated_at=now(),summary=nullif($3,'')
    #|WHERE id=$1 AND channel_id=$2 AND role='router' AND status IN ('idle','running','waiting')
    #|RETURNING id
  guard tx.query_opt(close, params=[router.session_id, router.channel_id, note])
    is Some(_) else {
    raise InactiveRouter
  }
  let create =
    #|INSERT INTO agent_sessions(channel_id,alias,role)
    #|VALUES($1,'router-'||gen_random_uuid(),'router') RETURNING id
  let next : Int64 = tx.query_one(create, params=[router.channel_id]).get(0)
  if eval_id is Some(id) {
    let transfer =
      #|UPDATE evals SET router_session_id=$4
      #|WHERE id=$1 AND channel_id=$2 AND router_session_id=$3 AND status='active'
      #|AND NOT EXISTS(SELECT 1 FROM decisions WHERE eval_id=$1)
      #|RETURNING id
    guard tx.query_opt(transfer, params=[
        id,
        router.channel_id,
        router.session_id,
        next,
      ])
      is Some(_) else {
      raise InactiveEval
    }
  }
  { channel_id: router.channel_id, session_id: next, }
}
