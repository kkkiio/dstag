///|
async fn main {
  let llm : &@agent_loop.LLM? = match @env.get_env_var("DS_ROUTER_API_KEY") {
    Some(key) if !key.trim().is_empty() => {
      let model_id = @env.get_env_var("DS_ROUTER_MODEL").unwrap_or(
        "deepseek-v4-flash",
      )
      let provider = @providers.DeepSeekProvider(api_key=key)
      Some(
        provider.new_llm(model_id) catch {
          err => fail("Failed to create Router model: \{err}")
        },
      )
    }
    _ => None
  }
  @application.run(llm~)
}
