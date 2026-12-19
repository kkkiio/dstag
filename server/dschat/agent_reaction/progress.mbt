///|
/// Parses an opaque Source locator, a thread key or a message id, into the
/// dschat message id. Locators of other Sources do not parse and are
/// ignored.
fn root_message(raw : String) -> Int64? {
  Some(@string.parse_int64(raw)) catch {
    _ => None
  }
}

///|
/// Clears every typing indicator so a restarted process leaves no stale
/// presence behind. Call once before Router workers start; resumed Evals
/// re-mark their own typing.
pub async fn sweep(db : @database.DB) -> Unit {
  ignore(
    db.execute(
      "UPDATE dschat_message_progress SET typing=false,updated_at=now() WHERE typing",
    ),
  )
}

///|
/// Projects Router activity into chat receipts and a single status per Thread.
priv struct Presence {}

///|
/// Creates a chat projection for Router turns.
pub fn sink() -> &@orchestration.ProgressSink {
  Presence::{ }
}

///|
impl @orchestration.ProgressSink for Presence with fn update(
  _self,
  db,
  channel,
  agent,
  thread,
  active,
  receipts,
) {
  guard root_message(thread) is Some(root) else { return }
  db.with_transaction(tx => {
    let mut state : String? = None
    for receipt in receipts {
      guard root_message(receipt.message) is Some(id) else { continue }
      let (emoji, status) : (String?, String?) = match receipt.progress {
        Some(Processing) => (Some("👀"), None)
        Some(Complete) => (Some("✅"), Some("complete"))
        Some(Forwarded) => (Some("✅"), Some("forwarded"))
        Some(Stopped) => (Some("✅"), Some("stopped"))
        Some(Failed) => (Some("❌"), Some("failed"))
        Some(NoReply) => (Some("❌"), Some("no_reply"))
        None => (None, None)
      }
      if status is Some(_) {
        state = status
      }
      if receipt.addressed {
        set_receipt(tx, channel, id, agent, emoji)
      }
    }
    let sql =
      #|INSERT INTO dschat_message_progress(message_id,channel_id,typing,state)
      #|SELECT id,channel_id,$3,$4 FROM dschat_messages
      #|WHERE id=$1 AND channel_id=$2 AND thread_root_id IS NULL AND deleted_at IS NULL
      #|ON CONFLICT (message_id) DO UPDATE SET typing=EXCLUDED.typing,
      #| state=COALESCE(EXCLUDED.state,dschat_message_progress.state),updated_at=now()
    ignore(tx.execute(sql, params=[root, channel, active, state]))
  })
}

///|
/// Clears presence signals dstag no longer owes one Channel: typing
/// indicators on root messages outside the active set and agent eyes on
/// messages outside it. Presence inside the set is kept untouched and
/// terminal reactions and progress states are never modified. Raises only
/// when dstag cannot answer; the caller treats this as best-effort.
pub async fn verify_presence(db : @database.DB, channel : Int64) -> Unit {
  let cutoff : String = db.query_one("SELECT clock_timestamp()::text").get(0)
  let active = @orchestration.active_presence(db, channel)
  let roots : Array[String] = []
  for key in active.threads {
    if root_message(key) is Some(_) {
      roots.push(key)
    }
  }
  let typing =
    #|UPDATE dschat_message_progress SET typing=false,updated_at=now()
    #|WHERE channel_id=$1 AND typing AND updated_at < $3::text::timestamptz
    #|AND message_id NOT IN (SELECT jsonb_array_elements_text($2::text::jsonb)::bigint)
  ignore(
    db.execute(typing, params=[
      channel,
      Json::array(roots.map(root => Json::string(root))).stringify(),
      cutoff,
    ]),
  )
  let eyes : Array[String] = []
  for raw in active.messages {
    if root_message(raw) is Some(_) {
      eyes.push(raw)
    }
  }
  let stale_eyes =
    #|DELETE FROM dschat_message_reactions r
    #|USING dschat_messages m
    #|WHERE r.message_id=m.id AND m.channel_id=$1
    #|AND r.actor_type='agent' AND r.emoji='👀' AND r.created_at < $3::text::timestamptz
    #|AND r.message_id NOT IN (SELECT jsonb_array_elements_text($2::text::jsonb)::bigint)
  ignore(
    db.execute(stale_eyes, params=[
      channel,
      Json::array(eyes.map(id => Json::string(id))).stringify(),
      cutoff,
    ]),
  )
}
