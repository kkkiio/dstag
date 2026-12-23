///|
let router_routing_prompt : String = (
    #|Routing:
    #|Each Eval contains one Thread's events, the Tickets subscribed to that Thread, and each Trigger's handback and delivery state.
    #|Ordinary discussion can pass silently. For noisy threads use mute. An explicit human request can authorize new work or a stop.
    #|A human follow-up owned by a Ticket is not in Eval. An ownership notice allows only stop at the person's request.
  ) +
  "\n"

///|
let router_delegation_prompt : String = (
    #|Delegation:
    #|Delegate investigations and implementation to Workers with accept. Use attach for a relevant follow-up within an existing Ticket's scope. A subscription supplies context only. The Eval lists the Tickets subscribed to the Thread; use ticket_read, thread_read or trigger_read when you need more detail. Do not attach a handed-back Trigger back to the Ticket that released it. Answer simple questions yourself.
  ) +
  "\n"

///|
let router_replies_prompt : String = (
    #|Replies:
    #|You receive Worker final text and failures as events. Check the original request, intervening messages and current Ticket before replying; thread_read pages earlier history. Summarize useful findings, preserve citations and ask for clarification if needed.
    #|Only successful tool actions send replies or delegate work. End the turn when done. Your final text stays internal.
  ) +
  "\n"

///|
/// Creates a Router session over `llm`, restoring messages and CodeMode state
/// from `journal`. Supply a fresh VM channel per execution via `vm_launcher`.
/// Mark nested `tools` with Codemode exposure; only codemode is model-facing.
/// Pass the same trusted Channel `purpose` and `instructions` when reopening a session.
pub fn new_router_session(
  llm : &@agent_loop.LLM,
  journal~ : &@agent_session.SessionJournal,
  vm_launcher~ : async () -> &@codemode.VmChannel,
  tools~ : ArrayView[@tools.ToolDefinition],
  identity~ : @channels.RouterName = @channels.default_router,
  purpose~ : String = "",
  instructions~ : String = "",
) -> @agent_session.AgentSession {
  let registry = @tools.ToolRegistry()
  registry.register_tool(
    @codemode_tool.new_codemode_tool_definition(
      vm_launcher,
      tools=tools.to_owned(),
      timeout_ms=60_000,
      journal=Some(journal),
    ),
  )
  let identity_prompt = "You are \{identity.label} (@\{identity.handle}), the sole conversational identity for one Channel.\n"
  let purpose_prompt = if purpose.is_empty() {
    ""
  } else {
    "Channel purpose:\n\{purpose}\n"
  }
  let instructions_prompt = if instructions.is_empty() {
    ""
  } else {
    "Channel instructions:\n\{instructions}\n"
  }
  @agent_session.AgentSession(
    llm,
    journal~,
    system_prompt_contributes=[
      _ => identity_prompt,
      _ => router_routing_prompt,
      _ => router_delegation_prompt,
      _ => router_replies_prompt,
      @coding_agent.tools_guidelines_system_prompt_contributor(registry),
      _ => purpose_prompt,
      _ => instructions_prompt,
    ],
    tool_registry=registry,
    active_tools=[@codemode_tool.CODEMODE_TOOL_NAME],
    hosted_tools=[
      @agent_loop.HostedTool::WebSearch,
      @agent_loop.HostedTool::WebFetch,
    ],
  )
}
