///|
async fn main {
  let api_key = match @env.get_env_var("DS_SERVANT_API_KEY") {
    Some(value) if !value.trim().is_empty() => Some(value)
    _ => @env.get_env_var("DS_ROUTER_API_KEY")
  }
  let llm : &@agent_loop.LLM? = match api_key {
    Some(key) if !key.trim().is_empty() => {
      let model_id = match @env.get_env_var("DS_SERVANT_MODEL") {
        Some(value) if !value.trim().is_empty() => value
        _ => @env.get_env_var("DS_ROUTER_MODEL").unwrap_or("deepseek-v4-flash")
      }
      let provider = @providers.DeepSeekProvider(api_key=key)
      Some(
        provider.new_llm(model_id) catch {
          err => fail("Failed to create Servant model: \{err}")
        },
      )
    }
    _ => None
  }
  @application.run(llm~)
}
