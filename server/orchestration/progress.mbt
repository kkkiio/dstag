///|
/// Describes Servant's handling of one human message.
pub(all) enum Progress {
  Processing
  Complete
  Forwarded
  Failed
  Stopped
  NoReply
}

///|
/// Identifies a human message using its Source locator and optional Servant status.
pub(all) struct Receipt {
  message : String
  addressed : Bool
  progress : Progress?
}

///|
/// Reports one Servant turn on its originating Thread, including turns with no human messages.
pub(open) trait ProgressSink {
  async fn update(
    Self,
    @database.DB,
    Int64,
    String,
    String,
    Bool,
    Array[Receipt],
  ) -> Unit
}

///|
/// Publishes Servant activity and ordered human receipts for a batch.
pub async fn report_batch(
  db : @database.DB,
  sink : &ProgressSink,
  agent : String,
  thread_id : Int64,
  channel_id : Int64,
  events : Array[Event],
  active~ : Bool,
  failed~ : Bool = false,
) -> Unit {
  let external_key : String? = match
    db.query_opt("SELECT external_key FROM threads WHERE id=$1", params=[
      thread_id,
    ]) {
    Some(row) => Some(row.get(0))
    None => None
  }
  guard external_key is Some(key) else { return }
  let receipts : Array[Receipt] = []
  for event in events {
    guard event.is_human && event.message_id is Some(message) else { continue }
    let progress : Progress? = if active {
      if event.addressed is Some(_) {
        Some(Processing)
      } else {
        None
      }
    } else if failed {
      if event.addressed is Some(_) {
        Some(Failed)
      } else {
        None
      }
    } else {
      let ticket : Bool = match
        db.query_opt("SELECT id FROM tickets WHERE origin_event_id=$1", params=[
          event.id,
        ]) {
        Some(_) => true
        None => false
      }
      if ticket {
        Some(Forwarded)
      } else {
        let replied : Bool = match
          db.query_opt(
            "SELECT id FROM outbox_messages WHERE in_reply_to_event_id=$1 LIMIT 1",
            params=[event.id],
          ) {
          Some(_) => true
          None => false
        }
        if replied {
          let stopped : Bool = match
            db.query_opt(
              "SELECT id FROM tickets WHERE origin_event_id=$1 AND status='ended' AND outcome='stopped'",
              params=[event.id],
            ) {
            Some(_) => true
            None => false
          }
          if stopped {
            Some(Stopped)
          } else {
            Some(Complete)
          }
        } else if event.addressed is Some(_) {
          Some(NoReply)
        } else {
          None
        }
      }
    }
    receipts.push({ message, addressed: event.addressed is Some(_), progress, })
  }
  sink.update(db, channel_id, agent, key, active, receipts)
}

///|
/// Lists active Servant Threads and message locators for a Channel.
pub(all) struct ActivePresence {
  threads : Array[String]
  messages : Array[String]
}

///|
/// Returns the presence dstag currently owes one Channel.
pub async fn active_presence(
  db : @database.DB,
  channel : Int64,
) -> ActivePresence {
  let threads =
    #|SELECT DISTINCT m.id::text
    #|FROM dschat_message_progress p JOIN dschat_messages m ON m.id=p.message_id
    #|WHERE p.channel_id=$1 AND p.typing AND m.thread_root_id IS NULL
  let messages =
    #|SELECT DISTINCT m.id::text
    #|FROM dschat_message_reactions r JOIN dschat_messages m ON m.id=r.message_id
    #|WHERE m.channel_id=$1 AND r.actor_type='agent' AND r.emoji='👀'
  {
    threads: db
    .query_all(threads, params=[channel])
    .map(row => (row.get(0) : String)),
    messages: db
    .query_all(messages, params=[channel])
    .map(row => (row.get(0) : String)),
  }
}
