///|
/// Replaces only this Router's status emoji on a live message in the Channel.
async fn set_receipt(
  tx : @database.Transaction,
  channel : Int64,
  message : Int64,
  agent : String,
  emoji : String?,
) -> Unit {
  let lock = "SELECT id FROM dschat_messages WHERE id=$1 AND channel_id=$2 AND deleted_at IS NULL FOR UPDATE"
  guard tx.query_opt(lock, params=[message, channel]) is Some(_) else { return }
  let clear =
    #|DELETE FROM dschat_message_reactions
    #|WHERE message_id=$1 AND actor_type='agent' AND actor_id=$2
    #|AND emoji IN ('👀','✅','❌') AND emoji IS DISTINCT FROM $3
  ignore(tx.execute(clear, params=[message, agent, emoji]))
  if emoji is Some(value) {
    ignore(
      tx.execute(
        "INSERT INTO dschat_message_reactions(message_id,actor_type,actor_id,emoji) VALUES($1,'agent',$2,$3) ON CONFLICT DO NOTHING",
        params=[message, agent, value],
      ),
    )
  }
}
