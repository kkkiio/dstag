///|
async fn main {
  let llm : &@agent_loop.LLM? = match @env.get_env_var("DS_ROUTER_API_KEY") {
    Some(key) if !key.trim().is_empty() =>
      Some(
        @providers.DeepSeekResponsesAPILLM(
          key,
          model_id=@env.get_env_var("DS_ROUTER_MODEL").unwrap_or(
            "deepseek-v4-flash",
          ),
        ),
      )
    _ => None
  }
  let agent : &@worker_scheduler.Agent? = if @env.get_env_var("DS_DEVIN_CLOUD") ==
    Some("1") {
    let options : Map[String, String] = Map([])
    for
      (key, variable) in [
        ("org_id", "DS_DEVIN_ORG"),
        ("repos", "DS_DEVIN_REPO"),
        ("persona_slug", "DS_DEVIN_PERSONA"),
        ("platform", "DS_DEVIN_PLATFORM"),
      ] {
      if @env.get_env_var(variable) is Some(value) {
        options[key] = value
      }
    }
    let cloud = @devin_cloud.DevinCloud::new(
      model=@env.get_env_var("DS_DEVIN_MODEL").unwrap_or("devin-swe21-high"),
      options~,
    )
    Some(cloud)
  } else {
    None
  }
  @application.run(llm~, cloud=agent)
}
