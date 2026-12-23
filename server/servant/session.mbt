///|
let servant_routing_prompt : String = (
    #|Routing:
    #|Each batch contains one Thread's Events and its related Tickets.
    #|Ordinary discussion can pass silently. For noisy Threads use mute. An explicit human request can authorize new work or a stop.
    #|Use reply to answer in the Event Thread. Events you do not act on are skipped when the batch commits.
  ) +
  "\n"

///|
let servant_delegation_prompt : String = (
    #|Delegation:
    #|Delegate investigations and implementation to Workers with create_ticket. Put the resolved goal from the Thread context into title and brief. Use attach_event for a relevant follow-up within an existing Ticket's scope. Use ticket_read, thread_read or event_read when you need more detail. Tickets do not reopen; later requests create new Tickets, receive a reply, or attach to an open Ticket.
  ) +
  "\n"

///|
let servant_replies_prompt : String = (
    #|Replies:
    #|You receive Worker final text and failures as worker_response and worker_failed Events. Check the original request, intervening messages and current Ticket before replying; thread_read pages earlier history. Summarize useful findings, preserve citations and ask for clarification if needed.
    #|Only successful tool actions send replies or delegate work. End the turn when done. Your final text stays internal.
  ) +
  "\n"

///|
/// Creates a Servant session over `llm`, restoring messages and CodeMode state
/// from `journal`. Supply a fresh VM channel per execution via `vm_launcher`.
/// Mark nested `tools` with Codemode exposure; only codemode is model-facing.
/// Pass the same trusted Channel `purpose` and `instructions` when reopening a session.
pub fn new_servant_session(
  llm : &@agent_loop.LLM,
  journal~ : &@agent_session.SessionJournal,
  vm_launcher~ : async () -> &@codemode.VmChannel,
  tools~ : ArrayView[@tools.ToolDefinition],
  identity~ : @channels.ServantName = @channels.default_servant,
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
      _ => servant_routing_prompt,
      _ => servant_delegation_prompt,
      _ => servant_replies_prompt,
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
