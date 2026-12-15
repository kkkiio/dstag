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
  @application.run(llm~)
}
