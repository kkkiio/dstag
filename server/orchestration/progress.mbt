///|
/// Describes Servant's handling of one human message.
#derive(Eq)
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
/// Classifies one message receipt from execution and disposition flags.
///
/// Non-human messages and messages without a Source locator never receive a
/// progress status. Active turns prefer Processing, failed turns prefer Failed,
/// and settled turns prefer Forwarded over replied/stopped/complete outcomes.
pub fn classify_receipt(
  is_human : Bool,
  addressed : Bool,
  has_message : Bool,
  active : Bool,
  failed : Bool,
  handled : Bool,
  replied : Bool,
  stopped : Bool,
) -> Progress? {
  guard is_human && has_message else { return None }
  if active {
    if addressed {
      Some(Processing)
    } else {
      None
    }
  } else if failed {
    if addressed {
      Some(Failed)
    } else {
      None
    }
  } else if handled {
    Some(Forwarded)
  } else if replied {
    if stopped {
      Some(Stopped)
    } else {
      Some(Complete)
    }
  } else if addressed {
    Some(NoReply)
  } else {
    None
  }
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
    let mut handled = false
    let mut replied = false
    let mut stopped = false
    if !active && !failed {
      handled = match
        db.query_opt(
          (
            #|SELECT 1 WHERE EXISTS(SELECT 1 FROM tickets WHERE origin_event_id=$1)
            #| OR EXISTS(SELECT 1 FROM ticket_events WHERE event_id=$1)
          ),
          params=[event.id],
        ) {
        Some(_) => true
        None => false
      }
      if !handled {
        replied = match
          db.query_opt(
            "SELECT id FROM outbox_messages WHERE in_reply_to_event_id=$1 LIMIT 1",
            params=[event.id],
          ) {
          Some(_) => true
          None => false
        }
        if replied {
          stopped = match
            db.query_opt(
              (
                #|SELECT 1 FROM outbox_messages o JOIN tickets t ON t.id=o.ticket_id
                #|WHERE o.in_reply_to_event_id=$1 AND t.status='ended' AND t.outcome='stopped' LIMIT 1
              ),
              params=[event.id],
            ) {
            Some(_) => true
            None => false
          }
        }
      }
    }
    let progress = classify_receipt(
      event.is_human,
      event.addressed is Some(_),
      event.message_id is Some(_),
      active,
      failed,
      handled,
      replied,
      stopped,
    )
    receipts.push({ message, addressed: event.addressed is Some(_), progress, })
  }
  sink.update(db, channel_id, agent, key, active, receipts)
}

///|
/// Lists active Servant Threads and currently processing message locators for a Channel.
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
    #|SELECT DISTINCT th.external_key
    #|FROM dschat_tasks t
    #|JOIN threads th ON th.id = CASE WHEN jsonb_typeof(t.args)='number' THEN (t.args #>> '{}')::bigint END
    #|JOIN sources s ON s.id=th.source_id
    #|JOIN channels c ON c.id=s.channel_id
    #|WHERE t.task_name='servant.evaluate' AND t.status='running' AND s.channel_id=$1
    #|AND COALESCE((c.config->>'servant_enabled')::boolean,true)
  let messages =
    #|SELECT DISTINCT e.meta->>'message_id'
    #|FROM dschat_tasks t
    #|JOIN threads th ON th.id = CASE WHEN jsonb_typeof(t.args)='number' THEN (t.args #>> '{}')::bigint END
    #|JOIN sources s ON s.id=th.source_id AND s.channel_id=$1
    #|JOIN events e ON e.thread_id=th.id
    #|JOIN dschat_message_reactions r ON r.actor_type='agent' AND r.emoji='👀'
    #|AND r.message_id::text = e.meta->>'message_id'
    #|WHERE t.task_name='servant.evaluate' AND t.status='running'
    #|AND e.is_human AND e.addressed IS NOT NULL AND e.meta ? 'message_id'
    #|AND t.started_at IS NOT NULL
    #|AND r.created_at >= to_timestamp(t.started_at::double precision / 1000)
  {
    threads: db
    .query_all(threads, params=[channel])
    .map(row => (row.get(0) : String)),
    messages: db
    .query_all(messages, params=[channel])
    .map(row => (row.get(0) : String)),
  }
}
