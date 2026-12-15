///|
priv struct AcceptanceModel {}

///|
impl @agent_loop.LLM for AcceptanceModel with fn generate(_, context, sink~) {
  let model = @faux.FauxLLM()
  let response = match context.messages.last() {
    Some(User(_)) => {
      let instructions = Json::string(context.system_prompt).stringify()
      let code =
        $|const instructions = \{instructions}
        #|const prefix = instructions.match(/(?:begin|start) (?:every |each |all )?(?:reply|replies|response|responses) with (.+)/i)?.[1] ?? ""
        #|const format = text => [prefix, text].filter(Boolean).join(" ")
        #|const {kind,text} = await tools.orchestrator_read({})
        #|if (kind === "source_event") {
        #|  const title = text.replace(/^@\w+\s*/i, "").slice(0,120)
        #|  await tools.orchestrator_route({action:"accept",title,acknowledgement:format("I'll look into that.")})
        #|} else {
        #|  await tools.orchestrator_reply({text:format(text)})
        #|}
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
priv struct AcceptanceWorker {}

///|
impl @worker_scheduler.Agent for AcceptanceWorker with fn run(_, turn, bind~) {
  bind(turn.assignment.to_string())
  "Reviewed the request: " + turn.title
}

///|
impl @worker_scheduler.Agent for AcceptanceWorker with fn terminate(_, _) {
  ()
}

///|
async fn main {
  @application.run(llm=Some(AcceptanceModel::{ }), agents={
    "reviewer": AcceptanceWorker::{ },
  })
}
