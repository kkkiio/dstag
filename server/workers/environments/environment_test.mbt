///|
async test "environment parses ssh and local definitions" {
  let ssh = @environments.parse({
    "type": "ssh",
    "host": "lab-shell",
    "port": 2222,
    "username": "agent",
    "private_key_file": "/keys/identity",
    "known_hosts_file": "/keys/known_hosts",
    "cwd": "/home/agent",
  })
  assert_eq(ssh.cwd(), "/home/agent")
  assert_true(ssh.snapshot() is { "transport": "ssh", "host": "lab-shell", .. })
  let local_env = @environments.parse({ "type": "local", "cwd": "/" })
  assert_eq(local_env.cwd(), "/")
  assert_true(local_env.snapshot() is { "transport": "local", "cwd": "/", .. })
  let invalid : Array[Json] = [
    { "type": "local", "cwd": "relative" },
    {
      "type": "ssh",
      "host": "lab",
      "port": 0,
      "username": "a",
      "private_key_file": "/k",
      "known_hosts_file": "/h",
      "cwd": "/w",
    },
    { "type": "unknown" },
  ]
  for item in invalid {
    let rejected = try {
      ignore(@environments.parse(item))
      false
    } catch {
      _ => true
    }
    assert_true(rejected)
  }
}

///|
async test "local environment runs bash in its cwd with an injected GitHub token" {
  let env = @environments.parse({ "type": "local", "cwd": "/" })
  let output = Ref(b"")
  let params : @bash_tool.BashExecParams = {
    command: "printf '%s:%s' \"$PWD\" \"${GH_TOKEN:+set}\"",
    cwd: "/",
    timeout: Some(5),
    on_data: Some(fn(chunk) { output.val = output.val + chunk.to_owned() }),
    override_envs: {},
    inherit_env: true,
  }
  let code = env.execute(params, Some("secret-token"))
  assert_eq(code, 0)
  assert_eq(@utf8.decode_lossy(output.val), "/:set")
}

///|
async test "local environment redacts GitHub tokens from command output" {
  let env = @environments.parse({ "type": "local", "cwd": "/" })
  let output = Ref(b"")
  let params : @bash_tool.BashExecParams = {
    command: "printf '%s' \"$GH_TOKEN\"",
    cwd: "/",
    timeout: Some(5),
    on_data: Some(fn(chunk) { output.val = output.val + chunk.to_owned() }),
    override_envs: {},
    inherit_env: true,
  }
  let code = env.execute(params, Some("secret-token"))
  assert_eq(code, 0)
  let text = @utf8.decode_lossy(output.val)
  assert_false(text.contains("secret-token"))
  assert_true(text.contains("[REDACTED]"))
}
