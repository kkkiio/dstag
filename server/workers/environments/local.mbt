///|
async fn execute_local(
  self : LocalEnvironment,
  p : @bash_tool.BashExecParams,
  token : String?,
) -> Int32 {
  let timeout = @cmp.minimum(p.timeout.unwrap_or(60), 300)
  let envs = p.override_envs.copy()
  match token {
    Some(value) => envs["GH_TOKEN"] = value
    None => ()
  }
  let secret = @utf8.encode(token.unwrap_or(""))
  let tail = Ref(b"")
  let on_data : ((BytesView) -> Unit)? = match p.on_data {
    Some(send) =>
      Some(fn(chunk) {
        tail.val = redact(tail.val + chunk.to_owned(), secret, send)
      })
    None => None
  }
  let request : @bash_tool.BashExecParams = {
    command: p.command,
    cwd: self.cwd,
    timeout: Some(timeout),
    on_data,
    override_envs: envs,
    inherit_env: p.inherit_env,
  }
  let code = @bash_tool.local_bash_exec(request)
  if p.on_data is Some(send) && !tail.val.is_empty() {
    send(tail.val)
  }
  code
}
