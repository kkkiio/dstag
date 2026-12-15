///|
#derive(FromJson)
pub struct Definition {
  environment : String
  model : String
  thinking : String
  api_key_env : String
  github : @github.Grant?
}

///|
pub fn build(
  db : @database.DB,
  config : Definition,
  raw : Json,
  app : @github.App?,
) -> (&@worker_scheduler.Agent, Json) raise {
  guard raw is { "type": "ssh", .. } else { fail("Expected SSH environment") }
  let env : Environment = @json.from_json(raw)
  guard config.model is ("opencode-go/glm-5.3" | "opencode/glm-5.3") &&
    config.thinking is ("low" | "high" | "max") else {
    fail("Invalid model or thinking level")
  }
  guard env.port > 0 && env.port <= 65535 && env.cwd.has_prefix("/") else {
    fail("Invalid SSH environment")
  }
  guard @env.get_env_var(config.api_key_env) is Some(key) && !key.is_empty() else {
    fail("Missing model credential")
  }
  let github = match config.github {
    None => None
    Some(grant) => {
      guard app is Some(app) else { fail("Missing GitHub App") }
      Some(@github.Access::new(app, grant))
    }
  }
  let snapshot : Map[String, Json] = {
    "type": "server_agent",
    "transport": "ssh",
    "environment": config.environment,
    "host": env.host,
    "port": env.port,
    "username": env.username,
    "cwd": env.cwd,
    "model": config.model,
    "thinking": config.thinking,
  }
  if github is Some(access) {
    snapshot["github"] = access.snapshot()
  }
  (Worker::{ db, env, config, key, github, }, Json::object(snapshot))
}
