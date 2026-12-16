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
      session.agent
      .system_prompt()
      .has_suffix("Channel instructions:\nKeep replies internal.\n"),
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

///|
async test "router snapshot exposes system prompt, codemode, and hosted tools" {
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
  let llm = @faux.FauxLLM()
  llm.set_responses([@faux.faux_message([@faux.faux_text("done")])])
  let session = @router_agent.new_router_session(
    llm,
    journal~,
    vm_launcher=() => TestVm::{ requests, },
    tools=[read],
    identity=@channels.RouterName::parse("rc1"),
    purpose="Shared workspace background.",
    instructions="Keep replies internal.",
  )
  session.prompt([{ content: [Text("route")], timestamp: 1, }])
  inspect(
    @trajectory_snapshot.Snapshot::from_entries(
      journal.get_entries(),
      system_prompt=session.system_prompt(),
      tools=session.tool_definitions(),
      hosted_tools=session.hosted_tools(),
    ).to_yaml(),
    content=(
      #|system_prompt: |
      #|  You are rc1 (@rc1), the sole conversational identity for one Channel.
      #|
      #|  Routing:
      #|  Each Eval contains events from one or more Threads.
      #|  Ordinary discussion can pass silently. For noisy threads use mute. An explicit human request can authorize new work or a stop.
      #|
      #|  Delegation:
      #|  Delegate investigations and implementation to Workers with accept. Use attach for a relevant follow-up within an existing Ticket's scope, including unaddressed human replies on a linked Thread. A subscription supplies context only. Read linked tickets before attaching. Answer simple questions yourself.
      #|
      #|  Replies:
      #|  You receive Worker final text and failures as events. Check the original request, intervening messages and current Ticket before replying. Summarize useful findings, preserve citations and ask for clarification if needed.
      #|  Only successful tool actions send replies or delegate work. End the turn when done. Your final text stays internal.
      #|
      #|  Guidelines:
      #|  - Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.
      #|
      #|  Channel purpose:
      #|  Shared workspace background.
      #|
      #|  Channel instructions:
      #|  Keep replies internal.
      #|
      #|tools:
      #|  - kind: function
      #|    name: codemode
      #|    description: |-
      #|      Run JavaScript that calls other tools. The input is raw JavaScript (not JSON, no code fence), run as an async function body in a QuickJS sandbox: top-level `await` and `return` work. No Node, file system, network, or timers.
      #|      - `await tools.<name>({ ...args })` resolves to a string, or an object if the tool's declaration says so, and rejects with an Error on failure. A tool whose declaration returns an object resolves on failure too when it returned that object; check its fields. Calls still running when the script ends are cancelled.
      #|      - The tools scripts can call are listed in the `codemode` section of the system prompt.
      #|      - Optional first line: `// @options: {"max_output_tokens": 10000, "timeout_ms": 60000}`
      #|
      #|      Globals:
      #|      - `text(value)`, `image(dataUrlOrImageBlock)`, `console.log(...)`, and top-level `return` add output; `exit()` ends the script. With several text items, each starts with a `==> text N/M <==` line, and `console` lines follow the other output in one `<console_output>` block. `image()` adds the image to the output.
      #|      - `store(key, value)` and `load(key)` keep JSON values across codemode calls.
      #|      - `ALL_TOOLS`: every callable tool's `{ name, description }`, where `description` is its `codemode tool declaration:` sample.
      #|    parameters:
      #|      type: object
      #|      required:
      #|        - code
      #|      properties:
      #|        code:
      #|          type: string
      #|          description: Raw JavaScript source.
      #|      additionalProperties: false
      #|
      #|  - kind: hosted
      #|    name: web_search
      #|
      #|  - kind: hosted
      #|    name: web_fetch
      #|
      #|messages:
      #|  - user: route
      #|
      #|  - assistant: done
      #|
    ),
  )
}
