///|
pub(all) suberror MembershipError {
  Forbidden
}

///|
/// Creates a private Channel with its first member and built-in Chat Source.
pub async fn create_channel(
  db : @database.DB,
  user : String,
  name : String,
) -> Int64 {
  let name = name.trim().to_owned()
  guard name.length() <= 80 else { raise @channels.InvalidRequest }
  db.with_transaction(tx => {
    let key : String = tx.query_one("SELECT gen_random_uuid()::text").get(0)
    let channel_id = @channels.create_channel(tx, channel_alias=key, name~)
    ignore(
      @channels.create_source(
        tx,
        channel_id~,
        source_alias="chat-\{key}",
        name~,
        kind="dschat",
      ),
    )
    ignore(
      tx.execute(
        "INSERT INTO dschat_channel_members(channel_id,user_id,role) VALUES ($1,$2,'owner')",
        params=[channel_id, user],
      ),
    )
    channel_id
  })
}

///|
/// Lists only the signed-in user's current memberships.
pub async fn list_channels(db : @database.DB, user : String) -> Array[Json] {
  let sql =
    #|SELECT json_build_object('id',c.id::text,'name',c.name,'role',m.role,
    #|  'inspect',COALESCE((c.config->>'inspect')::boolean,false),
    #|  'members',(SELECT count(*) FROM dschat_channel_members a WHERE a.channel_id=c.id AND a.dropped_at IS NULL))
    #|FROM channels c JOIN dschat_channel_members m ON m.channel_id=c.id
    #|WHERE m.user_id=$1 AND m.dropped_at IS NULL ORDER BY c.name,c.id
  db.query_all(sql, params=[user]).map(row => row.get(0))
}

///|
/// Locks an active membership for this transaction, rejecting inaccessible scopes.
pub async fn authorize(
  tx : @database.Transaction,
  user : String,
  channel : Int64,
  write~ : Bool = false,
) -> String {
  let sql =
    #|SELECT role FROM dschat_channel_members WHERE channel_id=$1 AND user_id=$2
    #|AND dropped_at IS NULL FOR SHARE
  guard tx.query_opt(sql, params=[channel, user]) is Some(row) else {
    raise @channels.NotFound
  }
  let role : String = row.get(0)
  guard !write || role != "guest" else { raise Forbidden }
  role
}

///|
/// Allows owners and admins to add an existing account without changing active roles.
pub async fn add_member(
  db : @database.DB,
  user : String,
  channel : Int64,
  email : String,
) -> Unit {
  db.with_transaction(tx => {
    let role = authorize(tx, user, channel)
    guard role == "owner" || role == "admin" else { raise Forbidden }
    let sql =
      #|INSERT INTO dschat_channel_members(channel_id,user_id)
      #|SELECT $1,id FROM "user" WHERE email=$2
      #|ON CONFLICT (channel_id,user_id) DO UPDATE SET dropped_at=NULL,
      #|role=CASE WHEN dschat_channel_members.dropped_at IS NULL THEN dschat_channel_members.role ELSE 'member' END
      #|RETURNING user_id
    guard tx.query_opt(sql, params=[channel, email]) is Some(_) else {
      raise @channels.NotFound
    }
  })
}

///|
/// Sets visibility of the Tickets tab for every member of the Channel.
/// Only active owners and admins may change this setting.
pub async fn set_inspect(
  db : @database.DB,
  user : String,
  channel : Int64,
  inspect : Bool,
) -> Unit {
  db.with_transaction(tx => {
    let role = authorize(tx, user, channel)
    guard role == "owner" || role == "admin" else { raise Forbidden }
    let sql =
      #|UPDATE channels SET config=config || jsonb_build_object('inspect',$2::boolean)
      #|WHERE id=$1
    ignore(tx.execute(sql, params=[channel, inspect]))
  })
}
