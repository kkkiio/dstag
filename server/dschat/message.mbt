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
  identity~ : @channels.ServantName = @channels.default_servant,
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
/// Pass `message` to retrieve an individual visible message. When the
/// served page itself shows agent presence, best-effort clears indicators
/// dstag no longer owes; the clear never fails the read.
pub async fn messages(
  db : @database.DB,
  user : String,
  channel : Int64,
  identity~ : @channels.ServantName = @channels.default_servant,
  root~ : Int64? = None,
  before~ : Int64? = None,
  search~ : String = "",
  message~ : Int64? = None,
) -> Array[Json] {
  let rows = db.with_transaction(tx => {
    ignore(authorize(tx, user, channel))
    let sql =
      #|SELECT json_build_object('id',m.id::text,'author',COALESCE(u.name,$7::text),
      #| 'root',m.thread_root_id::text,'kind',m.author_type,'content',m.content,'time',m.created_at,
      #| 'progress',CASE WHEN m.thread_root_id IS NULL AND (c.config->>'show_progress')::boolean THEN CASE WHEN p.typing THEN 'working' ELSE p.state END END,
      #| 'activity',CASE WHEN m.thread_root_id IS NULL AND p.typing THEN 'working' END,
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
      #|FROM dschat_messages m JOIN channels c ON c.id=m.channel_id
      #|LEFT JOIN dschat_message_progress p ON p.message_id=m.id
      #|LEFT JOIN "user" u ON u.id=m.author_id
      #|WHERE m.channel_id=$1
      #|AND ($6::bigint IS NULL OR m.id=$6)
      #|AND ($5::text<>'' OR m.thread_root_id IS NOT DISTINCT FROM $2::bigint)
      #|AND ($5='' OR strpos(lower(COALESCE(u.name,$7::text) || ' ' || m.content), lower($5))>0)
      #|AND ($3::bigint IS NULL OR m.id<$3) AND m.deleted_at IS NULL
      #|ORDER BY m.id DESC LIMIT 50
    let rows = tx.query_all(sql, params=[
      channel,
      root,
      before,
      user,
      search,
      message,
      identity.label,
    ])
    rows
  })
  let page = rows.map(row => (row.get(0) : Json))
  if shows_presence(page) {
    @agent_reaction.verify_presence(db, channel) catch {
      _ => ()
    }
  }
  page
}

///|
/// Reports whether a served page shows agent presence: a typing indicator
/// or an agent eyes reaction. Signals outside the page are invisible to
/// this reader and are left to whoever can see them.
fn shows_presence(page : Array[Json]) -> Bool {
  for row in page {
    if row is { "activity": String(_), .. } {
      return true
    }
    if row is { "reactions": Array(reactions), .. } {
      for reaction in reactions {
        if reaction is { "emoji": "👀", "agents": [String(_), ..], .. } {
          return true
        }
      }
    }
  }
  false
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
