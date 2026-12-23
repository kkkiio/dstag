///|
pub(all) suberror OrchestrationError {
  InvalidInput(String)
  InactiveThread
  InactiveServant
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
/// A Channel and its Servant AgentSession, rechecked at each business operation.
pub struct Servant {
  channel_id : Int64
  session_id : Int64
}

///|
/// Returns the active Servant for `channel_id`, creating an idle session if absent.
pub async fn ensure_servant(db : @database.DB, channel_id : Int64) -> Servant {
  let sql =
    #|INSERT INTO agent_sessions (channel_id, alias, role)
    #|VALUES ($1, 'servant-' || gen_random_uuid(), 'servant')
    #|ON CONFLICT (channel_id) WHERE role = 'servant' AND status IN ('idle','running','waiting')
    #|DO UPDATE SET channel_id = EXCLUDED.channel_id
    #|RETURNING id
  { channel_id, session_id: db.query_one(sql, params=[channel_id]).get(0), }
}

///|
async fn lock_servant(tx : @database.Transaction, servant : Servant) -> Unit {
  let sql =
    #|SELECT id FROM agent_sessions
    #|WHERE id = $1 AND channel_id = $2 AND role = 'servant'
    #|  AND status IN ('idle','running','waiting') FOR SHARE
  guard tx.query_opt(sql, params=[servant.session_id, servant.channel_id])
    is Some(_) else {
    raise InactiveServant
  }
}

///|
/// Replaces the active Servant session in the caller's transaction.
/// Seed the returned session before committing. A stale Servant aborts the replacement.
pub async fn handoff_servant(
  tx : @database.Transaction,
  servant : Servant,
  note : String,
) -> Servant {
  let close =
    #|UPDATE agent_sessions SET status='ended',ended_at=now(),updated_at=now(),summary=nullif($3,'')
    #|WHERE id=$1 AND channel_id=$2 AND role='servant' AND status IN ('idle','running','waiting')
    #|RETURNING id
  guard tx.query_opt(close, params=[
      servant.session_id,
      servant.channel_id,
      note,
    ])
    is Some(_) else {
    raise InactiveServant
  }
  let create =
    #|INSERT INTO agent_sessions(channel_id,alias,role)
    #|VALUES($1,'servant-'||gen_random_uuid(),'servant') RETURNING id
  let next : Int64 = tx.query_one(create, params=[servant.channel_id]).get(0)
  { channel_id: servant.channel_id, session_id: next, }
}
