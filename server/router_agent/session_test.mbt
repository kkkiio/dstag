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
      #|  Each Eval contains events from one Thread.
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

///|
fn call_frame(id : Int32, name : String, args : String) -> Json {
  { "type": "call", "id": id, "target": "tool", "name": name, "args": args }
}

///|
/// Plays back a read-then-reply tool conversation: the first result triggers
/// the reply call frame carrying `reply_args`, the second completes the script.
priv struct FollowupVm {
  inbox : @aqueue.Queue[Json]
  reply_args : String
  mut results : Int32
}

///|
impl @codemode.VmChannel for FollowupVm with fn send(self, data) {
  if data is { "type": "result", .. } {
    self.results += 1
    if self.results == 1 {
      self.inbox.put(call_frame(2, "orchestrator_reply", self.reply_args))
    } else if self.results == 2 {
      self.inbox.put({ "type": "done", "ok": true, "writes": "[]" })
    }
  }
}

///|
impl @codemode.VmChannel for FollowupVm with fn recv(self) {
  self.inbox.get()
}

///|
impl @codemode.VmChannel for FollowupVm with fn close(self) {
  self.inbox.close()
}

///|
async fn FollowupVm::new(reply_args : String) -> &@codemode.VmChannel {
  let inbox = @aqueue.Queue(kind=@aqueue.Unbounded)
  inbox.put(call_frame(1, "orchestrator_read", "{}"))
  FollowupVm::{ inbox, reply_args, results: 0, }
}

///|
fn json_tool_result(value : Json) -> @agent_loop.ToolResult {
  {
    content: [Text(value.stringify())],
    details: {},
    is_error: false,
    structured_content: Some(value),
    usage: None,
  }
}

///|
async test "router snapshot continues a thread follow-up after its own direct answer" {
  let journal = @agent_session.InMemorySessionJournal()
  let replies : Array[Json] = []
  let read : @tools.ToolDefinition = {
    name: "orchestrator_read",
    label: "Read",
    description: "Read routing context",
    prompt_guidelines: [],
    parameters: { "type": "object" },
    output_schema: Some({ "type": "object" }),
    exposure: Codemode,
    execution_mode: Sequential,
    constrained_sampling: JsonSchema(strict=false),
    execute: (_, _, _) => {
      let history : Array[Json] = [
        {
          "id": "3",
          "text": "你能大概画个线框图,让我知道模块之间的关系和职责吗",
          "actor": "ziheng",
        },
        {
          "id": "1",
          "text": "@ds dsh 仓库有 cua 相关的源码吗?",
          "actor": "ziheng",
        },
      ]
      json_tool_result({
        "tickets": [],
        "thread": history,
        "trigger_id": "3",
        "kind": "source_event",
        "text": "你能大概画个线框图,让我知道模块之间的关系和职责吗",
      })
    },
  }
  let reply : @tools.ToolDefinition = {
    name: "orchestrator_reply",
    label: "Reply",
    description: "Reply in the source conversation",
    prompt_guidelines: [],
    parameters: { "type": "object" },
    output_schema: Some({ "type": "object" }),
    exposure: Codemode,
    execution_mode: Sequential,
    constrained_sampling: JsonSchema(strict=false),
    execute: (_, args, _) => {
      replies.push(args)
      json_tool_result({ "decision_id": "9", "ticket_id": Json::null() })
    },
  }
  let llm = @faux.FauxLLM()
  let answer =
    #|const context = await tools.orchestrator_read({})
    #|await tools.orchestrator_reply({trigger_id: context.trigger_id, text: "CUA 在 dsh 里是内置能力"})
  let diagram =
    #|const context = await tools.orchestrator_read({})
    #|await tools.orchestrator_reply({trigger_id: context.trigger_id, text: "线框图如下"})
  llm.set_responses([
    @faux.faux_message(
      [@faux.faux_tool_call("codemode", { "code": answer }, id="vm-1")],
      stop_reason=ToolUse,
    ),
    @faux.faux_message([@faux.faux_text("answered")]),
    @faux.faux_message(
      [@faux.faux_tool_call("codemode", { "code": diagram }, id="vm-2")],
      stop_reason=ToolUse,
    ),
    @faux.faux_message([@faux.faux_text("continued")]),
  ])
  let payloads = [
    "{\"trigger_id\":\"1\",\"text\":\"CUA 在 dsh 里是内置能力\"}", "{\"trigger_id\":\"3\",\"text\":\"线框图如下\"}",
  ]
  let executions = Ref(0)
  let session = @router_agent.new_router_session(
    llm,
    journal~,
    vm_launcher=async fn() -> &@codemode.VmChannel {
      let payload = payloads[executions.val]
      executions.val += 1
      FollowupVm::new(payload)
    },
    tools=[read, reply],
    identity=@channels.RouterName::parse("ds"),
  )
  session.prompt([
    {
      content: [
        Text(
          "{\"eval\":\"1\",\"thread\":\"1\",\"triggers\":[{\"id\":\"1\",\"kind\":\"source_event\",\"thread\":\"1\",\"ticket\":null,\"assignment\":null,\"request\":null,\"actor\":\"ziheng\",\"human\":true,\"text\":\"@ds dsh 仓库有 cua 相关的源码吗?\",\"time\":\"2026-12-16T18:59:00Z\",\"addressed\":true,\"required\":true}]}",
        ),
      ],
      timestamp: 1,
    },
  ])
  session.prompt([
    {
      content: [
        Text(
          "{\"eval\":\"2\",\"thread\":\"1\",\"triggers\":[{\"id\":\"3\",\"kind\":\"source_event\",\"thread\":\"1\",\"ticket\":null,\"assignment\":null,\"request\":null,\"actor\":\"ziheng\",\"human\":true,\"text\":\"你能大概画个线框图,让我知道模块之间的关系和职责吗\",\"time\":\"2026-12-16T20:17:00Z\",\"addressed\":false,\"required\":false}]}",
        ),
      ],
      timestamp: 2,
    },
  ])
  assert_true(replies[0] is { "trigger_id": "1", .. })
  assert_true(replies[1] is { "trigger_id": "3", .. })
  inspect(
    @trajectory_snapshot.Snapshot::from_entries(journal.get_entries()).to_yaml(),
    content=(
      #|messages:
      #|  - user: |-
      #|      {"eval":"1","thread":"1","triggers":[{"id":"1","kind":"source_event","thread":"1","ticket":null,"assignment":null,"request":null,"actor":"ziheng","human":true,"text":"@ds dsh 仓库有 cua 相关的源码吗?","time":"2026-12-16T18:59:00Z","addressed":true,"required":true}]}
      #|
      #|  - assistant:
      #|      - tool_call: codemode
      #|        code: |-
      #|          const context = await tools.orchestrator_read({})
      #|          await tools.orchestrator_reply({trigger_id: context.trigger_id, text: "CUA 在 dsh 里是内置能力"})
      #|
      #|  - tool_result: codemode
      #|    calls:
      #|      - orchestrator_read({}) -> ok
      #|      - orchestrator_reply({"trigger_id":"1","text":"CUA 在 dsh 里是内置能力"}) -> ok
      #|    output: |
      #|      Script completed
      #|      Wall time 0.0 seconds
      #|      Output:
      #|
      #|  - assistant: answered
      #|
      #|  - user: |-
      #|      {"eval":"2","thread":"1","triggers":[{"id":"3","kind":"source_event","thread":"1","ticket":null,"assignment":null,"request":null,"actor":"ziheng","human":true,"text":"你能大概画个线框图,让我知道模块之间的关系和职责吗","time":"2026-12-16T20:17:00Z","addressed":false,"required":false}]}
      #|
      #|  - assistant:
      #|      - tool_call: codemode
      #|        code: |-
      #|          const context = await tools.orchestrator_read({})
      #|          await tools.orchestrator_reply({trigger_id: context.trigger_id, text: "线框图如下"})
      #|
      #|  - tool_result: codemode
      #|    calls:
      #|      - orchestrator_read({}) -> ok
      #|      - orchestrator_reply({"trigger_id":"3","text":"线框图如下"}) -> ok
      #|    output: |
      #|      Script completed
      #|      Wall time 0.0 seconds
      #|      Output:
      #|
      #|  - assistant: continued
      #|
    ),
  )
}
