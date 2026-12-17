///|
#derive(ToJson, FromJson)
pub struct MessageCreated {
  id : Int64
  root : Int64
  source : Int64
  author : String
  content : String
  occurred_at : String
  mentioned : Bool
  attachments : Array[String]?
}

///|
/// The durable event contract shared by Chat and its Source adapter.
pub let created : @tasks.Task[MessageCreated] = {
  name: "dschat.message_created",
  queue_name: "chat",
  max_attempts: 8,
}

///|
/// Persists a user's message and immutable event together. Replies must point
/// to a live top-level message in the same Channel.
pub async fn post(
  db : @database.DB,
  queue : &@tasks.DBTaskBackend,
  user : String,
  channel : Int64,
  content : String,
  identity~ : @channels.RouterName = @channels.default_router,
  root~ : Int64? = None,
  attachments~ : Array[String] = [],
  files~ : &@files.FileStore? = None,
) -> Int64 {
  let content = content.trim().to_owned()
  guard content.length() <= 16000 &&
    (!content.is_empty() || !attachments.is_empty()) else {
    raise @channels.InvalidRequest
  }
  db.with_transaction(tx => {
    ignore(authorize(tx, user, channel, write=true))
    if root is Some(id) {
      let lock =
        #|SELECT id FROM dschat_messages WHERE id=$1 AND channel_id=$2
        #|AND thread_root_id IS NULL AND deleted_at IS NULL FOR SHARE
      guard tx.query_opt(lock, params=[id, channel]) is Some(_) else {
        raise @channels.NotFound
      }
    }
    let insert =
      #|INSERT INTO dschat_messages(channel_id,thread_root_id,author_type,author_id,content)
      #|VALUES ($1,$2,'user',$3,$4)
      #|RETURNING id,created_at::text,content ~* ('(^|[[:space:]])@' || $5::text || '\M')
    let row = tx.query_one(insert, params=[
      channel,
      root,
      user,
      content,
      identity.handle,
    ])
    let id : Int64 = row.get(0)
    @attachments.bind_attachments(tx, channel, user, id, attachments, files~)
    let source = "SELECT id FROM sources WHERE channel_id=$1 AND type='dschat'"
    let event : MessageCreated = {
      id,
      root: root.unwrap_or(id),
      source: tx.query_one(source, params=[channel]).get(0),
      author: user,
      content,
      occurred_at: row.get(1),
      mentioned: row.get(2),
      attachments: if attachments.is_empty() {
        None
      } else {
        Some(attachments)
      },
    }
    ignore(created.enqueue(queue, tx, args=event))
    id
  })
}

///|
/// Lists the newest 50 messages before an exclusive ID cursor. Omit `root`
/// for the Channel timeline. A search includes replies across the Channel.
/// Pass `message` to retrieve an individual visible message.
pub async fn messages(
  db : @database.DB,
  user : String,
  channel : Int64,
  identity~ : @channels.RouterName = @channels.default_router,
  root~ : Int64? = None,
  before~ : Int64? = None,
  search~ : String = "",
  message~ : Int64? = None,
) -> Array[Json] {
  db.with_transaction(tx => {
    ignore(authorize(tx, user, channel))
    let sql =
      #|SELECT json_build_object('id',m.id::text,'author',COALESCE(u.name,$7::text),
      #| 'root',m.thread_root_id::text,'kind',m.author_type,'content',m.content,'time',m.created_at,
      #| 'progress',CASE WHEN m.thread_root_id IS NULL AND (c.config->>'show_progress')::boolean THEN (
      #|   SELECT CASE WHEN d.kind='stop' OR k.outcome='stopped' THEN 'stopped'
      #|     WHEN d.kind='unavailable' OR result.kind='unavailable' OR i.failed_at IS NOT NULL THEN 'failed'
      #|     WHEN d.kind='reply' OR result.kind IN ('reply','ignore') THEN 'complete'
      #|     ELSE 'working' END
      #|   FROM sources s JOIN threads th ON th.source_id=s.id
      #|   JOIN decisions d ON d.thread_id=th.id JOIN triggers t ON t.id=d.primary_trigger_id
      #|   LEFT JOIN inputs i ON i.trigger_id=t.id AND i.decision_id=d.id
      #|   LEFT JOIN tickets k ON k.id=i.ticket_id
      #|   LEFT JOIN triggers outcome ON outcome.assignment_id=i.delivered_to_assignment_id AND outcome.request_trigger_id=i.trigger_id
      #|   LEFT JOIN decisions result ON result.primary_trigger_id=outcome.id
      #|   WHERE s.channel_id=m.channel_id AND s.type='dschat' AND th.external_key=m.id::text
      #|     AND t.is_human AND d.kind IN ('accept','attach','stop','reply','unavailable')
      #|   ORDER BY d.decided_at DESC,d.id DESC LIMIT 1
      #| ) END,
      #| 'activity',CASE WHEN m.thread_root_id IS NULL THEN (
      #|   SELECT CASE WHEN EXISTS (
      #|     SELECT 1 FROM sources s JOIN threads th ON th.source_id=s.id
      #|     JOIN trigger_threads tt ON tt.thread_id=th.id AND tt.is_primary
      #|     JOIN triggers t ON t.id=tt.trigger_id
      #|     JOIN eval_triggers et ON et.trigger_id=t.id AND et.requeued_at IS NULL
      #|     JOIN evals e ON e.id=et.eval_id AND e.thread_id=th.id AND e.status='active'
      #|     WHERE s.channel_id=m.channel_id AND s.type='dschat' AND th.external_key=m.id::text
      #|     AND t.is_human AND t.addressed IS NOT NULL
      #|     AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.primary_trigger_id=t.id)
      #|   ) THEN 'working' ELSE NULL END
      #| ) ELSE NULL END,
      #| 'replies',(SELECT count(*) FROM dschat_messages r
      #|   WHERE r.channel_id=m.channel_id AND r.thread_root_id=m.id AND r.deleted_at IS NULL),
      #| 'reactions',COALESCE((SELECT json_agg(r ORDER BY emoji) FROM (
      #|   SELECT emoji,count(*) AS count,
      #|     bool_or(actor_type='user' AND actor_id=$4) AS active,
      #|     COALESCE(array_agg(DISTINCT actor_id) FILTER (WHERE actor_type='agent'),'{}') AS agents
      #|   FROM dschat_message_reactions WHERE message_id=m.id GROUP BY emoji
      #| ) r),'[]'::json),
      #| 'attachments',COALESCE((SELECT json_agg(json_build_object(
      #|   'id',a.id,'name',a.name,'content_type',a.content_type,'size',a.size,
      #|   'url','/api/channels/' || m.channel_id::text || '/attachments/' || a.id
      #| ) ORDER BY a.created_at,a.id) FROM dschat_attachments a WHERE a.message_id=m.id),'[]'::json))
      #|FROM dschat_messages m JOIN channels c ON c.id=m.channel_id LEFT JOIN "user" u ON u.id=m.author_id
      #|WHERE m.channel_id=$1
      #|AND ($6::bigint IS NULL OR m.id=$6)
      #|AND ($5::text<>'' OR m.thread_root_id IS NOT DISTINCT FROM $2::bigint)
      #|AND ($5='' OR strpos(lower(COALESCE(u.name,$7::text) || ' ' || m.content), lower($5))>0)
      #|AND ($3::bigint IS NULL OR m.id<$3) AND m.deleted_at IS NULL
      #|ORDER BY m.id DESC LIMIT 50
    tx
    .query_all(sql, params=[
      channel,
      root,
      before,
      user,
      search,
      message,
      identity.label,
    ])
    .map(row => row.get(0))
  })
}

///|
/// Toggles one supported reaction, serialized against other changes to the message.
pub async fn react(
  db : @database.DB,
  user : String,
  channel : Int64,
  message : Int64,
  emoji : String,
) -> Unit {
  guard ["👍", "❤️", "🎉", "👀", "✅", "❌"].contains(emoji) else {
    raise @channels.InvalidRequest
  }
  db.with_transaction(tx => {
    ignore(authorize(tx, user, channel, write=true))
    let lock = "SELECT id FROM dschat_messages WHERE id=$1 AND channel_id=$2 AND deleted_at IS NULL FOR UPDATE"
    guard tx.query_opt(lock, params=[message, channel]) is Some(_) else {
      raise @channels.NotFound
    }
    let toggle =
      #|WITH removed AS (
      #| DELETE FROM dschat_message_reactions WHERE message_id=$1 AND actor_type='user' AND actor_id=$2 AND emoji=$3 RETURNING id
      #|)
      #|INSERT INTO dschat_message_reactions(message_id,actor_type,actor_id,emoji)
      #|SELECT $1,'user',$2,$3 WHERE NOT EXISTS (SELECT 1 FROM removed)
    ignore(tx.execute(toggle, params=[message, user, emoji]))
  })
}

///|
/// Adds or removes an agent's reaction on a Channel message.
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
