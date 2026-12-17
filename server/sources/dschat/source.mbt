///|
/// Binds the committed event snapshot to a stable Source-local Trigger key.
pub fn handler(
  db : @database.DB,
  queues~ : @jobs.Queues? = None,
) -> @tasks.TaskHandler {
  @chat.created.bind((_, event) => {
    let meta : Map[String, Json] = {
      "message_id": Json::string(event.id.to_string()),
    }
    if event.attachments is Some(ids) && !ids.is_empty() {
      meta["attachments"] = Json::array(ids.map(id => Json::string(id)))
    }
    let result = @orchestration.ingest(
      db,
      queues~,
      source_id=event.source,
      thread_key=event.root.to_string(),
      event_key="message:\{event.id}:created",
      content=event.content,
      is_human=true,
      actor=Some(event.author),
      occurred_at=Some(event.occurred_at),
      addressed=if event.mentioned { Some(Mention) } else { None },
      meta=Json::object(meta),
    )
    Json::string(result.trigger_id.to_string())
  })
}

///|
/// Delivers committed replies to Chat without generating a new human Trigger.
pub async fn deliver(db : @database.DB) -> Unit {
  let sql =
    #|WITH pending AS (
    #| SELECT o.id,m.channel_id,m.id AS root,o.content FROM outbox_messages o
    #| JOIN threads th ON th.id=o.thread_id JOIN sources s ON s.id=th.source_id AND s.type='dschat'
    #| JOIN dschat_messages m ON m.channel_id=s.channel_id AND m.id::text=th.external_key
    #| WHERE o.status='pending' AND m.thread_root_id IS NULL AND m.deleted_at IS NULL
    #| AND (o.ticket_id IS NULL OR EXISTS (
    #|   SELECT 1 FROM tickets t WHERE t.id=o.ticket_id AND t.channel_id=s.channel_id))
    #| AND (o.agent_session_id IS NULL OR EXISTS (
    #|   SELECT 1 FROM agent_sessions a WHERE a.id=o.agent_session_id AND a.channel_id=s.channel_id))
    #| ORDER BY o.id LIMIT 32 FOR UPDATE OF o SKIP LOCKED
    #|), delivered AS (
    #| INSERT INTO dschat_messages(channel_id,thread_root_id,author_type,content)
    #| SELECT channel_id,root,'agent',content FROM pending ORDER BY id
    #|)
    #|UPDATE outbox_messages SET status='sent', sent_at=now(), updated_at=now()
    #|WHERE id IN (SELECT id FROM pending)
  ignore(db.execute(sql))
}
