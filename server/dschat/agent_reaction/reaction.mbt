///|
/// Adds or removes an agent's reaction on a Channel message. The message
/// must be live in the Channel. Raises `InvalidRequest` for an unsupported
/// emoji and `NotFound` for an unknown or deleted message.
pub async fn set_agent_reaction(
  db : @database.DB,
  channel : Int64,
  message : Int64,
  agent : String,
  emoji : String,
  active : Bool,
) -> Unit {
  guard ["👍", "❤️", "🎉", "👀", "✅", "❌"].contains(emoji) else {
    raise @channels.InvalidRequest
  }
  db.with_transaction(tx => {
    let lock = "SELECT id FROM dschat_messages WHERE id=$1 AND channel_id=$2 AND deleted_at IS NULL FOR UPDATE"
    guard tx.query_opt(lock, params=[message, channel]) is Some(_) else {
      raise @channels.NotFound
    }
    if active {
      ignore(
        tx.execute(
          "INSERT INTO dschat_message_reactions(message_id,actor_type,actor_id,emoji) VALUES($1,'agent',$2,$3) ON CONFLICT DO NOTHING",
          params=[message, agent, emoji],
        ),
      )
    } else {
      ignore(
        tx.execute(
          "DELETE FROM dschat_message_reactions WHERE message_id=$1 AND actor_type='agent' AND actor_id=$2 AND emoji=$3",
          params=[message, agent, emoji],
        ),
      )
    }
  })
}
