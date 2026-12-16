///|
priv struct Stdio(@json_process.Child)

///|
impl @jsonrpc.Transport for Stdio with fn send(self, data) {
  self.0.send(data)
}

///|
impl @jsonrpc.Transport for Stdio with fn recv(self) {
  Some(self.0.recv())
}

///|
impl @jsonrpc.Transport for Stdio with fn close(self) {
  self.0.close()
}

///|
/// An initialized ACP v2 peer scoped to a single CLI connection.
pub struct Client(@jsonrpc.Client)

///|
/// Run an operation while independently routing session updates, including
/// updates received before a request returns. Callbacks must not block.
pub async fn[T] with_client(
  command : String,
  args : Array[String],
  update~ : (String, Json) -> Unit,
  closed~ : () -> Unit,
  run : async (Client) -> T,
) -> T {
  @async.with_task_group(group => {
    let rpc = @jsonrpc.Client(Stdio(@json_process.spawn(group, command, args)))
    defer rpc.close()
    rpc.set_notification_handler((operation, params) => {
      if operation == "session/update" &&
        params is { "sessionId": String(id), "update": value, .. } {
        update(id, value)
      }
    })
    rpc.set_close_handler(closed)
    group.spawn_bg(no_wait=true, () => rpc.run_writer())
    group.spawn_bg(no_wait=true, () => rpc.run_message_pump())
    let client = Client(rpc)
    guard client.request("initialize", {
        "protocolVersion": 2,
        "info": { "name": "dstag", "version": "0.1.0" },
        "capabilities": {},
      })
      is { "protocolVersion": 2, .. } else {
      fail("ACP v2 required")
    }
    run(client)
  })
}

///|
/// Bound the wait for an RPC response separately from foreground execution.
pub async fn Client::request(
  self : Client,
  operation : String,
  params : Json,
) -> Json {
  @async.with_timeout(60000, () => self.0.request(method_=operation, params~))
}

///|
/// Cancel foreground work and wait for the peer to process the session close.
pub async fn Client::cancel(self : Client, session : String) -> Unit {
  let params : Json = { "sessionId": session }
  self.0.notify(method_="session/cancel", params~)
  ignore(self.request("session/close", params)) catch {
    @jsonrpc.ResponseError::Failed(code=-32601, ..) => ()
    e => raise e
  }
}
