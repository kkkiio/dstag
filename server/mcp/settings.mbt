///|
pub suberror ConnectionError {
  Unavailable
}

///|
fn valid_key(key : String) -> Bool {
  !key.is_empty() &&
  key.length() <= 64 &&
  key
  .iter()
  .all(c => {
    match c {
      '0'..<='9' | 'a'..<='z' | 'A'..<='Z' | '-' | '_' => true
      _ => false
    }
  })
}

///|
fn visible(key : String) -> Bool {
  key.to_lower()
  is ("x-mcp-readonly"
  | "x-mcp-toolsets"
  | "x-mcp-tools"
  | "x-mcp-lockdown"
  | "x-mcp-insiders")
}

///|
fn Runtime::view(
  self : Runtime,
  servers : Map[String, Json],
  admin : Bool,
) -> Json {
  let items : Array[Json] = []
  for name, config in servers {
    if !admin && config is { "installation": String(_), .. } {
      continue
    }
    if config is { "headers": Object(values), .. } && config is Object(fields) {
      let copy = fields.copy()
      let masked : Map[String, Json] = Map([])
      for key, value in values {
        masked[key] = if visible(key) { value } else { Json::null() }
      }
      copy["headers"] = Json(masked)
      copy["name"] = Json(name)
      items.push(Json(copy))
    }
  }
  let installations : Array[Json] = []
  if admin && self.policy.github is Some(app) {
    for key, installation in app.installations {
      installations.push({ "key": key, "owner": installation.owner })
    }
  }
  { "servers": items, "installations": installations, "urls": self.policy.urls }
}

///|
fn Policy::normalize(
  self : Policy,
  draft : Json,
  previous : Json?,
) -> Json raise {
  guard draft
    is {
      "url": String(url),
      "enabled": True
      | False as enabled,
      "headers": Object(values),
      ..
    } &&
    values.length() <= 24 else {
    raise @channels.InvalidRequest
  }
  let installation = match draft {
    { "installation": String(key), .. } => Json(key)
    { "installation": Null, .. } => Json::null()
    _ => raise @channels.InvalidRequest
  }
  let headers : Map[String, Json] = Map([])
  let seen : Set[String] = Set([])
  for key, v in values {
    let lower = key.to_lower()
    guard valid_key(key) &&
      !seen.contains(lower) &&
      !(lower
      is ("host"
      | "content-length"
      | "transfer-encoding"
      | "connection"
      | "proxy-authorization"
      | "cookie"
      | "upgrade")) &&
      !lower.has_prefix("mcp-") &&
      !(installation is String(_) && lower == "authorization") else {
      raise @channels.InvalidRequest
    }
    seen.insert(lower)
    let value = match v {
      String(s) => s
      Null => {
        guard previous
          is Some({ "url": String(old), "headers": Object(saved), .. }) &&
          old == url &&
          saved.get(key) is Some(String(s)) else {
          raise @channels.InvalidRequest
        }
        s
      }
      _ => raise @channels.InvalidRequest
    }
    guard value.length() <= 4096 && value.iter().all(c => c >= ' ' && c <= '~') else {
      raise @channels.InvalidRequest
    }
    headers[key] = Json(value)
  }
  let repositories = match draft {
    { "repositories": scope, .. } if installation is String(_) => scope
    _ => Json::null()
  }
  let config : Json = {
    "url": url,
    "headers": headers,
    "installation": installation,
    "repositories": repositories,
    "enabled": enabled,
  }
  ignore(self.requester(config))
  config
}

///|
/// Reads and changes a Channel's MCP servers for active administrators.
/// Network probes run outside the transaction and never return credentials.
pub async fn Runtime::settings(
  self : Runtime,
  db : @database.DB,
  user : String,
  channel : Int64,
  command : Json,
) -> Json {
  let admin = self.admins.contains(user)
  let servers : Map[String, Json] = db.with_transaction(tx => {
    guard @dschat.authorize(tx, user, channel) is ("admin" | "owner") else {
      raise @dschat.Forbidden
    }
    let write = command is { "action": "save" | "remove", .. }
    let sql = "SELECT COALESCE(config->'mcp','{}'::jsonb) FROM channels WHERE id=$1" +
      (if write { " FOR UPDATE" } else { "" })
    let data : Json = tx.query_one(sql, params=[channel]).get(0)
    guard data is Object(servers) else { raise @channels.InvalidRequest }
    if !admin {
      if command is { "installation": String(_), .. } ||
        command is { "action": "repositories", .. } {
        raise @dschat.Forbidden
      }
      if command is { "name": String(name), .. } &&
        servers.get(name) is Some({ "installation": String(_), .. }) {
        raise @dschat.Forbidden
      }
    }
    if write {
      guard command is { "name": String(name), .. } && valid_key(name) else {
        raise @channels.InvalidRequest
      }
      if command is { "action": "remove", .. } {
        servers.remove(name)
      } else {
        guard servers.contains(name) || servers.length() < 12 else {
          raise @channels.InvalidRequest
        }
        servers[name] = self.policy.normalize(command, servers.get(name))
      }
      ignore(
        tx.execute(
          "UPDATE channels SET config=jsonb_set(config,'{mcp}',$2::jsonb) WHERE id=$1",
          params=[channel, Json(servers).stringify()],
        ),
      )
    }
    servers
  })
  match command {
    { "action": "repositories", "installation": String(key), .. } => {
      let app = self.policy.app(key)
      let repos = @async.with_timeout(30000, () => app.repositories(key)) catch {
        e if @async.is_being_cancelled() => raise e
        _ => raise Unavailable
      }
      { "repositories": repos }
    }
    { "action": "test", "name": String(name), .. } if valid_key(name) => {
      let config = self.policy.normalize(command, servers.get(name))
      let conn = self.connect(name, config) catch {
        e if @async.is_being_cancelled() => raise e
        _ => raise Unavailable
      }
      defer conn.client.close()
      { "tools": conn.bindings.map(b => b.tool.name) }
    }
    { "action": "save" | "remove", "name": String(name), .. } => {
      self.invalidate(channel, name)
      self.view(servers, admin)
    }
    { "action": "list", .. } => self.view(servers, admin)
    _ => raise @channels.InvalidRequest
  }
}
