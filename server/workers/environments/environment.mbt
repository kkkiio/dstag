///|
pub struct Environment {
  priv kind : Kind
}

///|
priv enum Kind {
  Ssh(SshEnvironment)
  Local(LocalEnvironment)
}

///|
#derive(FromJson)
priv struct SshEnvironment {
  host : String
  port : Int32
  username : String
  private_key_file : String
  known_hosts_file : String
  cwd : String
}

///|
#derive(FromJson)
priv struct LocalEnvironment {
  cwd : String
}

///|
/// Parses and validates one deployment environment definition.
///
/// - `raw`: environment object with a `type` of `ssh` or `local`.
/// - Returns: the parsed environment, or raises when the definition is invalid.
pub fn parse(raw : Json) -> Environment raise {
  match raw {
    { "type": "ssh", .. } => {
      let config : SshEnvironment = @json.from_json(raw)
      guard config.port > 0 &&
        config.port <= 65535 &&
        config.cwd.has_prefix("/") else {
        fail("Invalid SSH environment")
      }
      { kind: Ssh(config), }
    }
    { "type": "local", .. } => {
      let config : LocalEnvironment = @json.from_json(raw)
      guard config.cwd.has_prefix("/") else {
        fail("Invalid local environment")
      }
      { kind: Local(config), }
    }
    _ => fail("Expected ssh or local environment")
  }
}

///|
/// Returns the working directory commands run in for this environment.
pub fn Environment::cwd(self : Environment) -> String {
  match self.kind {
    Ssh(config) => config.cwd
    Local(config) => config.cwd
  }
}

///|
/// Returns a JSON snapshot of the environment transport and target details.
pub fn Environment::snapshot(self : Environment) -> Map[String, Json] {
  match self.kind {
    Ssh(config) =>
      {
        "transport": "ssh",
        "host": config.host,
        "port": config.port,
        "username": config.username,
        "cwd": config.cwd,
      }
    Local(config) => { "transport": "local", "cwd": config.cwd }
  }
}

///|
/// Executes one bash request through this environment, optionally exposing a
/// short-lived GitHub token as `GH_TOKEN`.
///
/// - `self`: the configured environment.
/// - `p`: the bash tool request.
/// - `token`: optional GitHub token for this command.
/// - Returns: the command exit code.
pub async fn Environment::execute(
  self : Environment,
  p : @bash_tool.BashExecParams,
  token : String?,
) -> Int32 {
  match self.kind {
    Ssh(config) => execute_ssh(config, p, token)
    Local(config) => execute_local(config, p, token)
  }
}
