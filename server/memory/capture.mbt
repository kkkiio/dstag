///|
fn input_text(parts : ArrayView[@agent_loop.InputMessageContent]) -> String {
  let texts : Array[String] = []
  for part in parts {
    if part is Text(value) {
      texts.push(value)
    }
  }
  texts.join("\n")
}

///|
fn assistant_text(
  parts : ArrayView[@agent_loop.AssistantMessageContent],
) -> String {
  let texts : Array[String] = []
  for part in parts {
    if part is Text(value, ..) {
      texts.push(value)
    }
  }
  texts.join("\n")
}

///|
/// Returns an `AgentSession` listener that mirrors user, assistant and
/// tool-result text into the Channel memory log under `session_key`.
///
/// Thinking blocks, tool calls and images are not recorded. Empty extractions
/// are skipped by `log`.
pub fn mirror(
  db : @database.DB,
  channel_id : Int64,
  session_key : String,
) -> async (@agent_session.AgentSessionEvent) -> Unit {
  event => {
    match event {
      Loop(MessageEnd(User(message))) =>
        log(db, channel_id, session_key, "user", input_text(message.content))
      Loop(MessageEnd(Assistant(message))) =>
        log(
          db,
          channel_id,
          session_key,
          "assistant",
          assistant_text(message.content),
        )
      Loop(MessageEnd(ToolResult(result))) =>
        log(
          db,
          channel_id,
          session_key,
          "toolResult",
          input_text(result.content),
        )
      _ => ()
    }
  }
}

///|
/// Subscribes a memory mirror onto `session` keyed by the alias of
/// `agent_session_id`.
///
/// Resolves the alias once and fails when the AgentSession row is missing;
/// the caller decides whether that is fatal for the surrounding session run.
pub async fn attach(
  db : @database.DB,
  session : @agent_session.AgentSession,
  channel_id : Int64,
  agent_session_id : Int64,
) -> Unit {
  let key = session_alias(db, agent_session_id)
  session.subscribe(mirror(db, channel_id, key))
}
