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
  "'" + s.replace(old="'", new="'\\''") + "'"
}

///|
async fn Environment::execute(
  self : Environment,
  p : @bash_tool.BashExecParams,
) -> Int32 {
  let timeout = @cmp.minimum(p.timeout.unwrap_or(60), 300)
  let script = "cd -- " +
    quote(self.cwd) +
    " && exec bash -c " +
    quote(p.command)
  let args = [
    "-F",
    "/dev/null",
    "-T",
    "-n",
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
      let task = group.spawn(() => {
        @process.run(
          "/usr/bin/ssh",
          args,
          stdout=w,
          stderr=w,
          inherit_env=false,
        )
      })
      while r.read_some() is Some(data) {
        if p.on_data is Some(send) {
          send(data)
        }
      }
      task.wait()
    }
  })
}
