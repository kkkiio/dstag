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
}

///|
/// The durable event contract shared by Chat and its Source adapter.
pub let created : @tasks.Task[MessageCreated] = {
  name: "dschat.message_created",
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
  root~ : Int64? = None,
) -> Int64 {
  let content = content.trim().to_owned()
  guard !content.is_empty() && content.length() <= 16000 else {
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
      #|RETURNING id,created_at::text,content ~* '(^|[[:space:]])@ds\M'
    let row = tx.query_one(insert, params=[channel, root, user, content])
    let id : Int64 = row.get(0)
    let source = "SELECT id FROM sources WHERE channel_id=$1 AND type='dschat'"
    let event : MessageCreated = {
      id,
      root: root.unwrap_or(id),
      source: tx.query_one(source, params=[channel]).get(0),
      author: user,
      content,
      occurred_at: row.get(1),
      mentioned: row.get(2),
    }
    ignore(created.enqueue(queue, tx, args=event))
    id
  })
}

///|
/// Lists the newest 50 messages before an exclusive ID cursor. Omit `root`
/// for the Channel timeline; replies and reactions are scoped to the viewer.
pub async fn messages(
  db : @database.DB,
  user : String,
  channel : Int64,
  root~ : Int64? = None,
  before~ : Int64? = None,
) -> Array[Json] {
  db.with_transaction(tx => {
    ignore(authorize(tx, user, channel))
    let sql =
      #|SELECT json_build_object('id',m.id::text,'author',COALESCE(u.name,'DS'),
      #| 'kind',m.author_type,'content',m.content,'time',m.created_at,
      #| 'replies',(SELECT count(*) FROM dschat_messages r
      #|   WHERE r.channel_id=m.channel_id AND r.thread_root_id=m.id AND r.deleted_at IS NULL),
      #| 'reactions',COALESCE((SELECT json_agg(r ORDER BY emoji) FROM (
      #|   SELECT emoji,count(*) AS count,bool_or(user_id=$4) AS active
      #|   FROM dschat_message_reactions WHERE message_id=m.id GROUP BY emoji
      #| ) r),'[]'::json))
      #|FROM dschat_messages m LEFT JOIN "user" u ON u.id=m.author_id
      #|WHERE m.channel_id=$1 AND m.thread_root_id IS NOT DISTINCT FROM $2::bigint
      #|AND ($3::bigint IS NULL OR m.id<$3) AND m.deleted_at IS NULL
      #|ORDER BY m.id DESC LIMIT 50
    tx
    .query_all(sql, params=[channel, root, before, user])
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
  guard ["👍", "❤️", "🎉", "👀", "✅"].contains(emoji) else {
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
      #| DELETE FROM dschat_message_reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3 RETURNING id
      #|)
      #|INSERT INTO dschat_message_reactions(message_id,user_id,emoji)
      #|SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM removed)
    ignore(tx.execute(toggle, params=[message, user, emoji]))
  })
}
