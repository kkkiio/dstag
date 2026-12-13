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
