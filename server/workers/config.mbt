///|
#derive(FromJson)
priv struct Integrations {
  github : @github.App?
  mcp_urls : Array[String]?
}

///|
#derive(FromJson)
priv struct Deployment {
  integrations : Integrations?
  environments : Map[String, Json]?
  workers : Map[String, Json]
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
        @devin_cloud.DevinCloud::new(model~, options~, db=Some(db)),
        { "type": "devin_cloud", "model": model, "options": options },
      )
    }
    _ => fail("Invalid worker definition")
  }
}

///|
fn channel_managed(raw : Json) -> Bool raise {
  match raw {
    { "configurable_by": "channel_admin", .. } => true
    { "configurable_by": "workspace_admin", .. } => false
    { "configurable_by": _, .. } => fail("Invalid configurable_by")
    _ => false
  }
}

///|
/// Loads the worker catalog and refreshes existing Channel selections.
/// Retires selections for removed workers and rejects invalid configuration.
pub async fn configure(
  db : @database.DB,
  agents : Map[String, &@worker_scheduler.Agent],
  path : String?,
) -> (Map[String, @channels.WorkerDefinition], @github.App?, Array[String]) {
  let mut integrations : Integrations? = None
  let catalog : Map[String, @channels.WorkerDefinition] = Map([])
  for name, _ in agents {
    catalog[name] = { snapshot: { "type": name }, channel_managed: true, }
  }
  if path is Some(file) && !file.is_empty() {
    let deployment = parse(@fs.read_file(file).text())
    integrations = deployment.integrations
    for name, raw in deployment.workers {
      guard !name.trim().is_empty() && !agents.contains(name) else {
        fail("Invalid worker name")
      }
      let (agent, snapshot) = build(db, deployment, raw)
      agents[name] = agent
      catalog[name] = { snapshot, channel_managed: channel_managed(raw), }
    }
  }
  let sync =
    #|WITH catalog AS (SELECT key AS name, value->'snapshot' AS snapshot FROM jsonb_each($1::jsonb)),
    #|removed AS (DELETE FROM channel_worker_grants g
    #| WHERE NOT EXISTS (SELECT FROM catalog WHERE name=g.worker_name))
    #|UPDATE channel_worker_grants g SET snapshot=c.snapshot FROM catalog c
    #|WHERE g.worker_name=c.name AND g.snapshot IS DISTINCT FROM c.snapshot
  ignore(db.execute(sync, params=[@json.ToJson::to_json(catalog).stringify()]))
  (
    catalog,
    integrations.bind(i => i.github),
    integrations.bind(i => i.mcp_urls).unwrap_or([]),
  )
}
