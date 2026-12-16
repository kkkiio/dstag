///|
priv struct TestVm {
  requests : Array[Json]
}

///|
impl @codemode.VmChannel for TestVm with fn send(self, data) {
  self.requests.push(data)
}

///|
impl @codemode.VmChannel for TestVm with fn recv(_) {
  { "type": "done", "ok": true, "writes": "[[\"cursor\",\"42\"]]" }
}

///|
impl @codemode.VmChannel for TestVm with fn close(_) {
  ()
}

///|
async test "only CodeMode is exposed and the next session restores messages and VM state" {
  let journal = @agent_session.InMemorySessionJournal()
  let requests : Array[Json] = []
  let read : @tools.ToolDefinition = {
    name: "orchestrator_read",
    label: "Read",
    description: "Read routing context",
    prompt_guidelines: [],
    parameters: { "type": "object" },
    output_schema: None,
    exposure: Codemode,
    execution_mode: Sequential,
    constrained_sampling: JsonSchema(strict=true),
    execute: (_, _, _) => fail("unexpected tool call"),
  }
  for i in 0..<2 {
    let llm = @faux.FauxLLM()
    llm.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call(
            "codemode",
            { "code": "store('cursor', 42)" },
            id="vm-\{i}",
          ),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    let session = @router_agent.new_router_session(
      llm,
      journal~,
      vm_launcher=() => TestVm::{ requests, },
      tools=[read],
      identity=@channels.RouterName::parse("rc1"),
      instructions="Keep replies internal.",
    )
    assert_true(session.agent.system_prompt().has_prefix("You are rc1 (@rc1)"))
    assert_eq(session.active_tool_names().to_owned(), ["codemode"])
    assert_false(session.agent.has_tool(read.name))
    assert_true(
      session.agent.system_prompt().has_suffix("Keep replies internal."),
    )
    assert_eq(session.messages().length(), i * 4)
    session.prompt([{ content: [Text("route")], timestamp: 1, }])
    assert_true(
      session.messages()[i * 4 + 2] is ToolResult({ is_error: false, .. }),
    )
  }
  assert_true(
    requests
    is [
      { "data": { "tools": [{ "name": "orchestrator_read", .. }], .. }, .. },
      { "data": { "store": { "cursor": "42", .. }, .. }, .. },
    ],
  )
}
