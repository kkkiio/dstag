///|
priv struct AcceptanceModel {}

///|
impl @agent_loop.LLM for AcceptanceModel with fn generate(_, context, sink~) {
  let model = @faux.FauxLLM()
  let response = match context.messages.last() {
    Some(User(_)) => {
      let code =
        #|const { thread } = await tools.orchestrator_read({})
        #|const title = thread[0].text.replace(/^@ds\s*/i, "").slice(0,120)
        #|await tools.orchestrator_route({action:"accept",title,acknowledgement:"I'll look into that."})
      @faux.faux_message(
        [@faux.faux_tool_call("codemode", { "code": code })],
        stop_reason=ToolUse,
      )
    }
    _ => @faux.faux_message([@faux.faux_text("done")])
  }
  model.set_responses([response])
  model.generate(context, sink~)
}

///|
async fn main {
  @application.run(llm=Some(AcceptanceModel::{ }))
}
