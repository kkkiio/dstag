///|
let github_url = "https://api.githubcopilot.com/mcp/"

///|
priv struct Policy {
  github : @github.App?
  urls : Array[String]
}

///|
priv struct Connection {
  config : Json
  client : @client.McpClient
  bindings : Array[@pi_mcp.McpToolBinding]
  mut last_used : UInt64
}

///|
pub struct Runtime {
  priv group : @async.TaskGroup
  priv pending : Map[(Int64, String), Ref[Bool]]
  priv admins : Array[String]
  priv policy : Policy
  priv clients : Map[Int64, Map[String, Connection]]
}

///|
/// Owns MCP I/O for the lifetime of the application, independently of Router turns.
pub fn Runtime::new(
  group : @async.TaskGroup,
  github~ : @github.App? = None,
  admins~ : Array[String] = [],
  urls~ : Array[String] = [],
) -> Runtime {
  let runtime = Runtime::{
    group,
    admins,
    policy: { github, urls, },
    clients: {},
    pending: {},
  }
  group.spawn_bg(no_wait=true, () => {
    while true {
      @async.sleep(60000)
      let cutoff = @env.now() - 900000
      for channel in runtime.clients.keys().to_array() {
        if runtime.clients.get(channel) is Some(clients) {
          for name in clients.keys().to_array() {
            if clients.get(name) is Some(conn) && conn.last_used < cutoff {
              runtime.invalidate(channel, name)
            }
          }
        }
      }
    }
  })
  runtime
}

///|
fn Runtime::invalidate(self : Runtime, channel : Int64, name : String) -> Unit {
  if self.pending.remove_and_get((channel, name)) is Some(pending) {
    pending.val = false
  }
  if self.clients.get(channel) is Some(clients) {
    if clients.get(name) is Some(conn) {
      conn.client.close()
    }
    clients.remove(name)
    if clients.is_empty() {
      self.clients.remove(channel)
    }
  }
}

///|
fn Policy::app(self : Policy, installation : String) -> @github.App raise {
  guard self.github is Some(app) && app.installations.contains(installation) else {
    raise @dschat.Forbidden
  }
  app
}

///|
fn Policy::requester(self : Policy, config : Json) -> @remote.Requester? raise {
  guard config is { "url": String(url), .. } else {
    raise @channels.InvalidRequest
  }
  if config is { "installation": String(key), .. } {
    guard url == github_url else { raise @channels.InvalidRequest }
    let app = self.app(key)
    let ids = match config {
      { "repositories": "all", .. } => None
      { "repositories": Array(ids), .. } => {
        let selected : Array[String] = []
        for entry in ids {
          guard entry is String(id) else { raise @channels.InvalidRequest }
          selected.push(id)
        }
        Some(selected)
      }
      _ => raise @channels.InvalidRequest
    }
    let credential = app.credential(key, ids) catch {
      _ => raise @channels.InvalidRequest
    }
    return Some(async fn(method_, endpoint, headers) {
      guard endpoint == github_url else { raise @dschat.Forbidden }
      let token = credential.token() catch {
        e if @async.is_being_cancelled() => raise e
        _ => raise Unavailable
      }
      headers["User-Agent"] = "dstag"
      headers["Authorization"] = "Bearer " + token
      @http.request_stream(method_, endpoint, headers~)
    })
  }
  guard self.urls.contains(url) else { raise @dschat.Forbidden }
  None
}

///|
async fn Runtime::connect(
  self : Runtime,
  name : String,
  config : Json,
) -> Connection {
  let requester = self.policy.requester(config)
  guard config is { "url": String(url), "headers": raw, .. } else {
    raise @channels.InvalidRequest
  }
  let headers : Map[String, String] = @json.from_json(raw)
  @async.with_timeout(12000, () => {
    let client = @remote.connect(
      self.group,
      url~,
      headers~,
      requester?,
      client_name="dstag",
      client_version="0.1.0",
    ).client()
    errdefer client.close()
    let bindings = @pi_mcp.bind_tools(
      client,
      client.list_tools(),
      server=name,
      timeout_ms=25000,
    )
    { config, client, bindings, last_used: @env.now(), }
  })
}

///|
async fn Runtime::bindings(
  self : Runtime,
  channel : Int64,
  name : String,
  config : Json,
) -> Array[@pi_mcp.McpToolBinding] {
  if self.clients.get(channel).bind(m => m.get(name)) is Some(conn) &&
    conn.config == config &&
    !conn.client.is_closed() {
    conn.last_used = @env.now()
    return conn.bindings
  }
  self.invalidate(channel, name)
  let current = Ref(true)
  self.pending[(channel, name)] = current
  defer (if current.val { self.pending.remove((channel, name)) })
  let conn = self.connect(name, config) catch {
    e if @async.is_being_cancelled() => raise e
    _ => return []
  }
  if !current.val {
    conn.client.close()
    return []
  }
  if !self.clients.contains(channel) {
    self.clients[channel] = {}
  }
  self.clients[channel][name] = conn
  conn.bindings
}

///|
/// Reuses Channel connections and discovers independent servers concurrently.
/// Unavailable endpoints contribute no tools until a later turn can reconnect.
pub async fn Runtime::tools(
  self : Runtime,
  channel : Int64,
  configs : Json,
) -> Array[@tools.ToolDefinition] {
  guard configs is Object(servers) else { return [] }
  let tasks : Array[async () -> Array[@pi_mcp.McpToolBinding]] = []
  for name, config in servers {
    if config is { "enabled": true, .. } {
      tasks.push(async fn() { self.bindings(channel, name, config) })
    }
  }
  if tasks.is_empty() {
    return []
  }
  let bindings = []
  for tools in @async.all(tasks) {
    bindings.append(tools)
  }
  @pi_mcp.build_mcp_tool_definitions(bindings)
}
