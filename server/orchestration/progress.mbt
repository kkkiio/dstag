///|
/// Describes the Router's handling of one human message.
pub(all) enum Progress {
  Processing
  Complete
  Forwarded
  Failed
  Stopped
  NoReply
}

///|
/// Identifies a human message using its Source locator and optional Router disposition.
pub(all) struct Receipt {
  message : String
  addressed : Bool
  progress : Progress?
}

///|
/// Reports one Router turn on its originating Thread, including turns with no human messages.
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
/// Publishes the Router's activity and ordered human receipts for a single Eval.
/// Committed decisions survive retries. Internal reports affect activity only.
pub async fn Eval::report(
  self : Eval,
  db : @database.DB,
  sink : &ProgressSink,
  agent : String,
  active~ : Bool,
) -> Unit {
  let sql =
    #|SELECT th.external_key,CASE WHEN t.is_human THEN t.meta->>'message_id' END,
    #| d.kind,t.addressed IS NOT NULL
    #|FROM evals e JOIN threads th ON th.id=e.thread_id
    #|JOIN eval_triggers et ON et.eval_id=e.id AND et.requeued_at IS NULL
    #|JOIN triggers t ON t.id=et.trigger_id
    #|LEFT JOIN decisions d ON d.primary_trigger_id=t.id
    #|WHERE e.id=$1 AND e.channel_id=$2 ORDER BY t.occurred_at,t.id
  let rows = db.query_all(sql, params=[self.id, self.channel_id])
  guard rows is [first, ..] else { return }
  let receipts : Array[Receipt] = []
  for row in rows {
    guard (row.get(1) : String?) is Some(message) else { continue }
    let progress : Progress? = match (row.get(2) : String?) {
      Some("reply") => Some(Complete)
      Some("accept" | "attach") => Some(Forwarded)
      Some("stop") => Some(Stopped)
      Some("unavailable") => Some(Failed)
      Some(_) => if (row.get(3) : Bool) { Some(NoReply) } else { None }
      None => if active { Some(Processing) } else { None }
    }
    receipts.push({ message, addressed: row.get(3), progress, })
  }
  sink.update(db, self.channel_id, agent, first.get(0), active, receipts)
}

///|
/// Lists the active Router Threads and human message locators for a Channel.
pub(all) struct ActivePresence {
  threads : Array[String]
  messages : Array[String]
}

///|
/// Returns the presence dstag currently owes one Channel. Evals of a
/// Channel with the Router disabled never count, so a stalled Eval cannot
/// pin an indicator forever. Raises only when the query fails.
pub async fn active_presence(
  db : @database.DB,
  channel : Int64,
) -> ActivePresence {
  let threads =
    #|SELECT DISTINCT th.external_key
    #|FROM threads th
    #|JOIN sources s ON s.id=th.source_id AND s.channel_id=$1
    #|JOIN channels c ON c.id=s.channel_id
    #|JOIN evals e ON e.thread_id=th.id AND e.channel_id=s.channel_id AND e.status='active'
    #|WHERE COALESCE((c.config->>'router_enabled')::boolean,true)
  let messages =
    #|SELECT t.meta->>'message_id'
    #|FROM triggers t
    #|JOIN channels c ON c.id=t.channel_id AND c.id=$1
    #|JOIN eval_triggers et ON et.trigger_id=t.id AND et.requeued_at IS NULL
    #|JOIN evals e ON e.id=et.eval_id AND e.status='active'
    #|WHERE t.is_human AND t.addressed IS NOT NULL AND COALESCE((c.config->>'router_enabled')::boolean,true)
    #|AND t.meta->>'message_id' IS NOT NULL
  {
    threads: db
    .query_all(threads, params=[channel])
    .map(row => (row.get(0) : String)),
    messages: db
    .query_all(messages, params=[channel])
    .map(row => (row.get(0) : String)),
  }
}
