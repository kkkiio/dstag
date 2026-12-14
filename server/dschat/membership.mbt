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
  devin~ : Bool = true,
) -> Int64 {
  let name = name.trim().to_owned()
  guard name.length() <= 80 else { raise @channels.InvalidRequest }
  db.with_transaction(tx => {
    let key : String = tx.query_one("SELECT gen_random_uuid()::text").get(0)
    let channel_id = @channels.create_channel(tx, channel_alias=key, name~, config={
      "devin_cloud": devin,
    })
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
    #|  'devinCloud',COALESCE((c.config->>'devin_cloud')::boolean,true),
    #|  'serverAgent',COALESCE((c.config->>'server_agent')::boolean,false) AND g.channel_id IS NOT NULL,
    #|  'serverGranted',g.channel_id IS NOT NULL AND m.role IN ('owner','admin'),
    #|  'customKey',g.encrypted_key IS NOT NULL AND m.role IN ('owner','admin'),
    #|  'purpose',COALESCE(c.config->>'purpose',''),
    #|  'routerEnabled',COALESCE((c.config->>'router_enabled')::boolean,true),
    #|  'routerPrompt',CASE WHEN m.role IN ('owner','admin') THEN COALESCE(c.config->>'router_prompt','') END,
    #|  'showProgress',COALESCE((c.config->>'show_progress')::boolean,false),
    #|  'inspect',COALESCE((c.config->>'inspect')::boolean,false),
    #|  'members',(SELECT json_agg(u.name ORDER BY u.name,u.id)
    #|    FROM dschat_channel_members a JOIN "user" u ON u.id=a.user_id
    #|    WHERE a.channel_id=c.id AND a.dropped_at IS NULL))
    #|FROM channels c JOIN dschat_channel_members m ON m.channel_id=c.id
    #|LEFT JOIN server_agent_grants g ON g.channel_id=c.id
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
/// Updates selected Channel preferences for an active owner or admin.
/// Invalid fields reject the whole change. Purpose allows 1000 characters and prompt allows 8000.
pub async fn update_settings(
  db : @database.DB,
  user : String,
  channel : Int64,
  settings : Json,
  devin~ : Bool = false,
  key_secret~ : String? = None,
) -> Unit {
  db.with_transaction(tx => {
    let role = authorize(tx, user, channel)
    guard role == "owner" || role == "admin" else { raise Forbidden }
    guard settings is Object(fields) && !fields.is_empty() else {
      raise @channels.InvalidRequest
    }
    let patch : Map[String, Json] = Map([])
    for key, value in fields {
      if key == "purpose" {
        guard value is String(text) && text.length() <= 1000 else {
          raise @channels.InvalidRequest
        }
        patch[key] = Json::string(text.trim().to_owned())
        continue
      }
      if key == "serverAgent" || key == "openCodeKey" {
        guard key_secret is Some(secret) &&
          tx.query_opt(
            "SELECT channel_id FROM server_agent_grants WHERE channel_id=$1 FOR UPDATE",
            params=[channel],
          )
          is Some(_) else {
          raise Forbidden
        }
        if key == "openCodeKey" {
          guard value is String(token) && token.length() <= 4096 else {
            raise @channels.InvalidRequest
          }
          let sql =
            #|UPDATE server_agent_grants SET encrypted_key=pgp_sym_encrypt(NULLIF($2::text,''),$3::text,'cipher-algo=aes256') WHERE channel_id=$1
          ignore(
            tx.execute(sql, params=[channel, token.trim().to_owned(), secret]),
          )
          continue
        }
      }
      let column = match (key, value) {
        ("serverAgent", True | False) => "server_agent"
        ("devinCloud", False) => "devin_cloud"
        ("devinCloud", True) if devin => "devin_cloud"
        ("inspect", True | False) => "inspect"
        ("routerEnabled", True | False) => "router_enabled"
        ("showProgress", True | False) => "show_progress"
        ("routerPrompt", String(text)) if text.length() <= 8000 =>
          "router_prompt"
        _ => raise @channels.InvalidRequest
      }
      patch[column] = value
    }
    ignore(
      tx.execute(
        "UPDATE channels SET config=config || $2::text::jsonb WHERE id=$1",
        params=[channel, Json::object(patch).stringify()],
      ),
    )
  })
}
