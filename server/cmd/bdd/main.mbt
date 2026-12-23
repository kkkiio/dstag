///|
priv struct AcceptanceModel {}

///|
impl @agent_loop.LLM for AcceptanceModel with fn generate(_, context, sink~) {
  let model = @faux.FauxLLM()
  let response = match context.messages.last() {
    Some(User(user)) => {
      let prompt = match user.content {
        [Text(text), ..] => text
        _ => ""
      }
      let instructions = Json::string(context.system_prompt).stringify()
      let embedded = Json::string(prompt).stringify()
      let code =
        $|const instructions = \{instructions}
        $|const prompt = \{embedded}
        #|const prefix = instructions.match(/(?:begin|start) (?:every |each |all )?(?:reply|replies|response|responses) with (.+)/i)?.[1] ?? ""
        #|const format = text => [prefix, text].filter(Boolean).join(" ")
        #|const kind = prompt.match(/<event[^>]*kind="([^"]*)"/)?.[1] ?? "source_event"
        #|const text = prompt.match(/<event_text>([\s\S]*?)<\/event_text>/)?.[1]?.trim() ?? ""
        #|if (kind === "worker_response") {
        #|  await tools.servant_route({action:"reply",text: format(text)})
        #|} else if (kind === "worker_failed") {
        #|} else {
        #|  const title = text.replace(/^@\w+\s*/i, "").slice(0,120)
        #|  await tools.servant_route({action:"create_ticket",title,acknowledgement:format("I'll look into that.")})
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
impl @worker_scheduler.Agent for AcceptanceWorker with fn run(_, turn) {
  "Reviewed the request: " + turn.title
}

///|
async fn main {
  @application.run(llm=Some(AcceptanceModel::{ }), agents={
    "reviewer": AcceptanceWorker::{ },
  })
}
