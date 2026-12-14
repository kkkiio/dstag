///|
#derive(FromJson)
priv struct Environment {
  host : String
  port : Int32
  username : String
  private_key_file : String
  known_hosts_file : String
  cwd : String
}

///|
fn quote(s : String) -> String {
  "'" + s.replace_all(old="'", new="'\\''") + "'"
}

///|
async fn Environment::execute(
  self : Environment,
  p : @bash_tool.BashExecParams,
  token : String?,
) -> Int32 {
  let timeout = @cmp.minimum(p.timeout.unwrap_or(60), 300)
  let prefix = if token is Some(_) {
    "IFS= read -r GH_TOKEN && export GH_TOKEN && "
  } else {
    ""
  }
  let script = prefix +
    "cd -- " +
    quote(self.cwd) +
    " && exec bash -c " +
    quote(p.command)
  let args = [
    "-F",
    "/dev/null",
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "GlobalKnownHostsFile=/dev/null",
    "-o",
    "UserKnownHostsFile=" + self.known_hosts_file,
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ForwardAgent=no",
    "-i",
    self.private_key_file,
    "-l",
    self.username,
    "-p",
    self.port.to_string(),
    "--",
    self.host,
    script,
  ]
  @async.with_timeout(timeout * 1000, async fn() {
    let (r, w) = @process.read_from_process()
    defer r.close()
    @async.with_task_group() <| group => {
      let (input, writer) = @process.write_to_process()
      group.spawn_bg(() => {
        defer writer.close()
        if token is Some(value) {
          writer.write(value + "\n")
        }
      })
      let task = group.spawn(() => {
        @process.run(
          "/usr/bin/ssh",
          args,
          stdin=input,
          stdout=w,
          stderr=w,
          inherit_env=false,
        )
      })
      let secret = @utf8.encode(token.unwrap_or(""))
      let mut tail = b""
      while r.read_some() is Some(data) {
        if p.on_data is Some(send) {
          tail = redact(tail + data, secret, send)
        }
      }
      if p.on_data is Some(send) && !tail.is_empty() {
        send(tail)
      }
      task.wait()
    }
  })
}

///|
fn redact(data : Bytes, secret : Bytes, send : (BytesView) -> Unit) -> Bytes {
  if secret.is_empty() {
    send(data)
    return b""
  }
  let mut start = 0
  while data[start:].find(secret) is Some(offset) {
    if offset > 0 {
      send(data[start:start + offset])
    }
    send(b"[REDACTED]")
    start += offset + secret.length()
  }
  let end = @cmp.maximum(start, data.length() - secret.length() + 1)
  if end > start {
    send(data[start:end])
  }
  data[end:].to_owned()
}
