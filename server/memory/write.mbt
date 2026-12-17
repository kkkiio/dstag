///|
/// Records one message into the Channel memory log, best-effort.
///
/// `session_key` is the producing AgentSession alias stored verbatim and
/// never parsed. `role` must be `user`, `assistant` or `toolResult`; other
/// roles and empty content are skipped. `toolResult` content is truncated to
/// 8192 characters at write time while `user` and `assistant` content is
/// never truncated. Repeated content within one session is dropped through
/// the dedup index, and database failures are ignored so logging never
/// interrupts a live session.
///
/// The `toolResult` bound never splits a character: it keeps the first
/// 8192 characters through `offset_of_nth_char`, so multibyte content
/// truncates at a character boundary.
///
/// Example:
///
/// ```
/// @memory.log(db, channel_id, "router-1", "user", "Please check the login flow")
/// ```
pub async fn log(
  db : @database.DB,
  channel_id : Int64,
  session_key : String,
  role : String,
  content : String,
) -> Unit {
  guard role == "user" || role == "assistant" || role == "toolResult" else {
    return
  }
  guard !content.is_empty() else { return }
  let bounded = if role == "toolResult" {
    take_chars(content, 8192)
  } else {
    content
  }
  let sql =
    #|INSERT INTO memory_raw_logs(channel_id,session_key,role,content)
    #|VALUES ($1,$2,$3,$4)
    #|ON CONFLICT DO NOTHING
  ignore(db.execute(sql, params=[channel_id, session_key, role, bounded])) catch {
    _ => ()
  }
}

///|
/// Keep the first `limit` characters of `content` without splitting one.
/// Content at or below the limit returns unchanged.
fn take_chars(content : String, limit : Int32) -> String {
  if !content.char_length_ge(limit) {
    return content
  }
  match content.offset_of_nth_char(limit) {
    Some(offset) => content[:offset].to_owned()
    None => content
  }
}

///|
/// Returns the alias of one AgentSession, used verbatim as the memory
/// session key.
///
/// Fails when no `agent_sessions` row exists for `agent_session_id`.
pub async fn session_alias(
  db : @database.DB,
  agent_session_id : Int64,
) -> String {
  let sql = "SELECT alias FROM agent_sessions WHERE id=$1"
  guard db.query_opt(sql, params=[agent_session_id]) is Some(row) else {
    fail("unknown agent session \{agent_session_id}")
  }
  row.get(0)
}
