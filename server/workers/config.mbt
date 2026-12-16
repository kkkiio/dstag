///|
#derive(FromJson)
priv struct Integrations {
  github : @github.App?
  mcp_urls : Array[String]?
}

///|
#derive(FromJson)
priv struct Grant {
  channel : String
  workers : Array[String]
}

///|
#derive(FromJson)
priv struct Deployment {
  integrations : Integrations?
  environments : Map[String, Json]?
  workers : Map[String, Json]
  grants : Array[Grant]
}

///|
fn parse(source : String) -> Deployment raise {
  guard @yaml.Yaml::load_from_string(source) is [doc] else {
    fail("Expected one workers YAML document")
  }
  @json.from_json(doc.to_json())
}

///|
fn build(
  db : @database.DB,
  deployment : Deployment,
  raw : Json,
) -> (&@worker_scheduler.Agent, Json) raise {
  match raw {
    { "type": "server_agent", .. } => {
      let config : @server_agent.Definition = @json.from_json(raw)
      guard deployment.environments is Some(envs) &&
        envs.get(config.environment) is Some(env) else {
        fail("Unknown worker environment")
      }
      @server_agent.build(
        db,
        config,
        env,
        deployment.integrations.bind(fn(i) { i.github }),
      )
    }
    { "type": "devin_cloud", "model": String(model), .. } => {
      let options : Map[String, String] = match raw {
        { "options": value, .. } => @json.from_json(value)
        _ => {}
      }
      (
        @devin_cloud.DevinCloud::new(model~, options~),
        { "type": "devin_cloud", "model": model, "options": options },
      )
    }
    _ => fail("Invalid worker definition")
  }
}

///|
/// Registers deployment workers and synchronizes grants while preserving Channel preferences.
pub async fn configure(
  db : @database.DB,
  agents : Map[String, &@worker_scheduler.Agent],
  path : String?,
) -> (Json, @github.App?, Array[String]) {
  let mut integrations : Integrations? = None
  let grants : Array[Json] = []
  for name, _ in agents {
    grants.push({ "worker_name": name, "snapshot": { "type": name } })
  }
  if path is Some(file) && !file.is_empty() {
    let deployment = parse(@fs.read_file(file).text())
    integrations = deployment.integrations
    let snapshots : Map[String, Json] = Map([])
    for name, raw in deployment.workers {
      guard !name.trim().is_empty() && !agents.contains(name) else {
        fail("Invalid worker name")
      }
      let (agent, snapshot) = build(db, deployment, raw)
      agents[name] = agent
      snapshots[name] = snapshot
    }
    for grant in deployment.grants {
      let channel = @string.parse_int64(grant.channel)
      guard channel > 0 else { fail("Invalid grant channel") }
      for name in grant.workers {
        guard snapshots.get(name) is Some(snapshot) else {
          fail("Unknown worker in grant: \{name}")
        }
        grants.push({
          "channel_id": channel.to_string(),
          "worker_name": name,
          "snapshot": snapshot,
        })
      }
    }
  }
  let desired = Json::array(grants)
  let sync =
    #|WITH desired AS (
    #| SELECT c.id AS channel_id,g.worker_name,g.snapshot FROM jsonb_to_recordset($1::jsonb) AS g(channel_id bigint,worker_name text,snapshot jsonb)
    #| JOIN channels c ON g.channel_id=c.id OR g.channel_id IS NULL
    #|), removed AS (DELETE FROM channel_worker_grants g
    #| WHERE NOT EXISTS(SELECT FROM desired d WHERE d.channel_id=g.channel_id AND d.worker_name=g.worker_name))
    #|INSERT INTO channel_worker_grants(channel_id,worker_name,snapshot)
    #|SELECT * FROM desired ON CONFLICT(channel_id,worker_name) DO UPDATE SET snapshot=excluded.snapshot
  ignore(db.execute(sync, params=[desired.stringify()]))
  (
    desired,
    integrations.bind(i => i.github),
    integrations.bind(i => i.mcp_urls).unwrap_or([]),
  )
}
