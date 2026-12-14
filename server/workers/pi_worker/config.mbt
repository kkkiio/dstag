///|
#derive(FromJson)
priv struct Definition {
  environment : String
  description : String
  model : String
  thinking : String
  api_key_env : String
  system_prompt : String
  channels : Array[Int64]
  github : @github.Grant?
}

///|
#derive(FromJson)
priv struct Integrations {
  github : @github.App?
}

///|
#derive(FromJson)
priv struct Deployment {
  integrations : Integrations?
  environments : Map[String, Environment]
  workers : Map[String, Definition]
}

///|
pub async fn configure(
  db : @database.DB,
  agents : Map[String, &@worker_scheduler.Agent],
  path : String?,
) -> Unit {
  let deployment : Deployment = match path {
    Some(file) => @json.from_json(@json.parse(@fs.read_file(file).text()))
    None => { integrations: None, environments: Map([]), workers: Map([]), }
  }
  let grants : Array[Json] = []
  for id, config in deployment.workers {
    guard !id.is_empty() &&
      id != "devin_cloud" &&
      config.model is ("opencode-go/glm-5.3" | "opencode/glm-5.3") &&
      config.thinking is ("low" | "high" | "max") else {
      fail("Invalid worker \{id}")
    }
    guard deployment.environments.get(config.environment) is Some(env) &&
      env.port > 0 &&
      env.port <= 65535 &&
      env.cwd.has_prefix("/") else {
      fail("Invalid SSH environment for \{id}")
    }
    guard @env.get_env_var(config.api_key_env) is Some(key) && !key.is_empty() else {
      fail("Missing model credential for \{id}")
    }
    let github = match config.github {
      None => None
      Some(grant) => {
        guard deployment.integrations is Some({ github: Some(app), }) else {
          fail("Missing GitHub App for worker " + id)
        }
        Some(@github.Access::new(app, grant))
      }
    }
    agents[id] = Worker::{ db, env, config, key, github, }
    let snapshot : Map[String, Json] = {
      "environment": config.environment,
      "host": env.host,
      "port": env.port,
      "username": env.username,
      "cwd": env.cwd,
      "model": config.model,
      "thinking": config.thinking,
      "system_prompt": config.system_prompt,
    }
    if github is Some(access) {
      snapshot["github"] = access.snapshot()
    }
    for channel in config.channels {
      grants.push({
        "channel_id": channel.to_string(),
        "worker_id": id,
        "description": config.description,
        "snapshot": Json::object(snapshot),
      })
    }
  }
  db.with_transaction(tx => {
    let sync =
      #|WITH desired AS (SELECT * FROM jsonb_to_recordset($1::text::jsonb) AS g(channel_id bigint,worker_id text,description text,snapshot jsonb)),
      #|removed AS (DELETE FROM channel_worker_grants g WHERE worker_id<>'devin_cloud'
      #| AND NOT EXISTS(SELECT FROM desired d WHERE d.channel_id=g.channel_id AND d.worker_id=g.worker_id))
      #|INSERT INTO channel_worker_grants(channel_id,worker_id,description,snapshot)
      #|SELECT * FROM desired ON CONFLICT(channel_id,worker_id) DO UPDATE SET description=excluded.description,snapshot=excluded.snapshot
    ignore(tx.execute(sync, params=[Json::array(grants).stringify()]))
    if agents.contains("devin_cloud") {
      ignore(
        tx.execute(
          "INSERT INTO channel_worker_grants(channel_id,worker_id,description) SELECT id,'devin_cloud','Hosted repository work' FROM channels ON CONFLICT DO NOTHING",
        ),
      )
    } else {
      ignore(
        tx.execute(
          "DELETE FROM channel_worker_grants WHERE worker_id='devin_cloud'",
        ),
      )
    }
  })
}
