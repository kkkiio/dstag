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
    let channel_id = @channels.create_channel(tx, channel_alias=key, name~, config={})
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
pub async fn list_channels(
  db : @database.DB,
  user : String,
  catalog~ : Map[String, @channels.WorkerDefinition] = Map([]),
  workspace_admin~ : Bool = false,
) -> Array[Json] {
  let sql =
    #|WITH available AS (
    #| SELECT key AS worker_name,value->'snapshot' AS snapshot FROM jsonb_each($2::jsonb)
    #| WHERE $3::boolean OR (value->>'channel_managed')::boolean)
    #|SELECT json_build_object('id',c.id::text,'name',c.name,'role',m.role,
    #|  'workers',COALESCE((SELECT json_agg(json_build_object('name',g.worker_name,
    #|    'assigned',g.assigned,'editable',g.editable,
    #|    'type',g.snapshot->>'type','model',g.snapshot->>'model','thinking',g.snapshot->>'thinking',
    #|    'environment',g.snapshot->>'environment','transport',g.snapshot->>'transport',
    #|    'github',CASE WHEN g.snapshot ? 'github' THEN json_build_object('owner',g.snapshot#>>'{github,owner}',
    #|      'repositories',g.snapshot#>'{github,grant,repositories}','permissions',g.snapshot#>'{github,grant,permissions}') END,'description',g.description,'enabled',g.enabled) ORDER BY g.worker_name)
    #|   FROM (
    #|     SELECT a.worker_name,a.snapshot,a.description,a.enabled,true AS assigned,
    #|       EXISTS(SELECT FROM available w WHERE w.worker_name=a.worker_name) AS editable
    #|     FROM channel_worker_grants a WHERE a.channel_id=c.id
    #|     UNION ALL
    #|     SELECT w.worker_name,w.snapshot,'',false,false,true FROM available w
    #|     WHERE NOT EXISTS(SELECT FROM channel_worker_grants a WHERE a.channel_id=c.id AND a.worker_name=w.worker_name)
    #|   ) g WHERE m.role IN ('owner','admin')),'[]'),
    #|  'purpose',COALESCE(c.config->>'purpose',''),
    #|  'routerEnabled',COALESCE((c.config->>'router_enabled')::boolean,true),
    #|  'routerPrompt',CASE WHEN m.role IN ('owner','admin') THEN COALESCE(c.config->>'router_prompt','') END,
    #|  'showProgress',COALESCE((c.config->>'show_progress')::boolean,false),
    #|  'inspect',COALESCE((c.config->>'inspect')::boolean,false),
    #|  'wiki',COALESCE((c.config->>'wiki')::boolean,false),
    #|  'members',(SELECT json_agg(u.name ORDER BY u.name,u.id)
    #|    FROM dschat_channel_members a JOIN "user" u ON u.id=a.user_id
    #|    WHERE a.channel_id=c.id AND a.dropped_at IS NULL))
    #|FROM channels c JOIN dschat_channel_members m ON m.channel_id=c.id
    #|WHERE m.user_id=$1 AND m.dropped_at IS NULL ORDER BY c.name,c.id
  db
  .query_all(sql, params=[
    user,
    @json.ToJson::to_json(catalog).stringify(),
    workspace_admin,
  ])
  .map(row => row.get(0))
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
  catalog~ : Map[String, @channels.WorkerDefinition] = Map([]),
  workspace_admin~ : Bool = false,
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
      if key == "workers" {
        guard value is Object(changes) else { raise @channels.InvalidRequest }
        for name, change in changes {
          guard catalog.get(name) is Some(definition) &&
            (workspace_admin || definition.channel_managed) else {
            raise Forbidden
          }
          if change is Null {
            ignore(
              tx.execute(
                "DELETE FROM channel_worker_grants WHERE channel_id=$1 AND worker_name=$2",
                params=[channel, name],
              ),
            )
            continue
          }
          guard change is Object(settings) && !settings.is_empty() else {
            raise @channels.InvalidRequest
          }
          for field, v in settings {
            match (field, v) {
              ("add", True) => ()
              ("enabled", True | False) => ()
              ("description", String(text)) if text.length() <= 1000 => ()
              _ => raise @channels.InvalidRequest
            }
          }
          if settings.contains("add") {
            let insert =
              #|INSERT INTO channel_worker_grants(channel_id,worker_name,snapshot,enabled,description)
              #|VALUES($1,$2,$3::jsonb,COALESCE(($4::jsonb->>'enabled')::boolean,true),COALESCE(trim($4::jsonb->>'description'),''))
              #|ON CONFLICT DO NOTHING RETURNING worker_name
            guard tx.query_opt(insert, params=[
                channel,
                name,
                definition.snapshot.stringify(),
                change.stringify(),
              ])
              is Some(_) else {
              raise @channels.InvalidRequest
            }
            continue
          }
          guard tx.query_opt(
              (
                #|UPDATE channel_worker_grants SET enabled=COALESCE(($3::jsonb->>'enabled')::boolean,enabled),
                #| description=COALESCE(trim($3::jsonb->>'description'),description)
                #|WHERE channel_id=$1 AND worker_name=$2 RETURNING worker_name
              ),
              params=[channel, name, change.stringify()],
            )
            is Some(_) else {
            raise Forbidden
          }
        }
        continue
      }
      let column = match (key, value) {
        ("inspect", True | False) => "inspect"
        ("wiki", True | False) => "wiki"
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
