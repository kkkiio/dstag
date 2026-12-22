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
/// Builds one deployment-defined built-in Worker agent and its Channel snapshot.
///
/// - `db`: database used for the Worker's Session journal, memory and authorization.
/// - `config`: validated Worker definition fields.
/// - `env`: parsed execution environment from the deployment catalog.
/// - `app`: optional GitHub App used by the Worker's repository grant.
/// - Returns: the Agent and the non-secret snapshot stored on Channel grants.
pub fn build(
  db : @database.DB,
  config : Definition,
  env : @environments.Environment,
  app : @github.App?,
) -> (&@worker_scheduler.Agent, Json) raise {
  guard config.environment.trim() != "" else {
    fail("Missing worker environment")
  }
  guard config.model is ("opencode-go/glm-5.3" | "opencode/glm-5.3") &&
    config.thinking is ("low" | "high" | "max") else {
    fail("Invalid model or thinking level")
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
  let snapshot = env.snapshot()
  snapshot["environment"] = Json::string(config.environment)
  snapshot["model"] = Json::string(config.model)
  snapshot["thinking"] = Json::string(config.thinking)
  if github is Some(access) {
    snapshot["github"] = access.snapshot()
  }
  (Worker::{ db, env, config, key, github, }, Json::object(snapshot))
}
