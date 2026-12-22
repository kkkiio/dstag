///|
fn snapshot_tool_catalog(tools : Array[@tools.ToolDefinition]) -> String {
  let builder = StringBuilder()
  for tool in tools {
    builder <+ "- name: \{tool.name}\n"
    builder <+ "  description: \{tool.description}\n"
    builder <+ "  parameters: \{tool.parameters.stringify()}\n"
  }
  builder.to_string()
}

///|
fn normalize_wall_time(yaml : String) -> String {
  yaml
  .split("\n")
  .map(line => {
    if line.contains("Wall time") {
      line.split("Wall time").collect()[0] + "Wall time <elapsed> seconds"
    } else {
      line
    }
  })
  .collect()
  .join("\n")
}

///|
async test "router subscription snapshot shows delivery, owned refusal and stop" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
  defer @async.protect_from_cancel(() => container.cleanup())
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(
      container.connection_string(ssl_mode="disable"),
    )
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    db.batch_execute(@fs.read_file("../migrations/dstag/schema.sql").text())
    let channel = @channels.create_channel(
      db,
      channel_alias="team",
      name="Team",
    )
    ignore(
      db.execute(
        "INSERT INTO channel_worker_grants(channel_id,worker_name,description) VALUES($1,'worker','Worker')",
        params=[channel],
      ),
    )
    let source = @channels.create_source(
      db,
      channel_id=channel,
      source_alias="chat",
      name="Chat",
      kind="dschat",
    )
    let router = @orchestration.ensure_router(db, channel)
    let request = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="login-redirect",
      event_key="root",
      content="@ds 登录后一直跳到 /login，请修复",
      is_human=true,
      actor=Some("alice"),
      addressed=Some(Mention),
      occurred_at=Some("2026-12-22T09:00:00Z"),
    )
    let eval = @orchestration.begin_eval(db, router, policy_version="v1").unwrap()
    let accepted = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=request.trigger_id,
      Accept(title="Fix redirect after login", acknowledgement=Some("On it")),
    )
    @orchestration.finish_eval(db, router, eval.id)
    let ticket = accepted.ticket_id.unwrap()
    let related = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="payment-timeout",
      event_key="related-root",
      content="支付页面偶发超时",
      is_human=true,
      actor=Some("alice"),
      addressed=Some(Mention),
      occurred_at=Some("2026-12-22T09:01:00Z"),
    )
    let related_eval = @orchestration.begin_eval(
      db,
      router,
      policy_version="v1",
    ).unwrap()
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=related_eval.id,
        trigger_id=related.trigger_id,
        Ignore(reason="related context"),
      ),
    )
    @orchestration.finish_eval(db, router, related_eval.id)
    ignore(
      db.execute(
        "INSERT INTO thread_subscriptions(thread_id,ticket_id,kind) VALUES($1,$2,'context')",
        params=[related.thread_id, ticket],
      ),
    )
    let context = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="payment-timeout",
      event_key="context-update",
      content="支付超时仍复现",
      is_human=true,
      actor=Some("alice"),
      addressed=Some(Mention),
      occurred_at=Some("2026-12-22T09:02:00Z"),
    )
    let context_eval = @orchestration.begin_eval(
      db,
      router,
      policy_version="v1",
    ).unwrap()
    let queues : @jobs.Queues = {
      tasks: @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks"),
    }
    let eval_tools = @orchestrator_tools.for_eval(
      db,
      queues,
      router,
      context_eval,
      {},
    )
    inspect(
      snapshot_tool_catalog(eval_tools),
      content=(
        #|- name: router_read
        #|  description: Read the trigger, Thread history, open Tickets and delivery ownership. A Ticket with owned=true currently owns this human follow-up; handed_back_by lists Tickets that released it.
        #|  parameters: {"type":"object","properties":{"trigger_id":{"type":"string"}},"required":[],"additionalProperties":false}
        #|- name: router_route
        #|  description: Decide one trigger_id. No worker is enabled for new work. Attach continues an existing ticket_id and is refused when that Ticket handed this Trigger back. Stop needs ticket_id and a user-facing confirmation in reason. Ignore needs reason. Mute ordinary discussion for 1-86400 seconds. Optional evidence IDs cite other events without deciding them. Owned follow-ups may only be stopped.
        #|  parameters: {"type":"object","properties":{"action":{"type":"string","enum":["attach","ignore","stop","mute"]},"trigger_id":{"type":"string"},"evidence":{"type":"array","items":{"type":"string"}},"title":{"type":"string"},"acknowledgement":{"type":"string"},"reason":{"type":"string"},"ticket_id":{"type":"string"},"seconds":{"type":"integer"}},"required":["action"],"additionalProperties":false}
        #|- name: router_reply
        #|  description: Send a reply in the source conversation for trigger_id, including a Worker's result. Optional evidence IDs cite other events.
        #|  parameters: {"type":"object","properties":{"trigger_id":{"type":"string"},"text":{"type":"string"},"evidence":{"type":"array","items":{"type":"string"}}},"required":["text"],"additionalProperties":false}
        #|
      ),
    )
    let eval_code = "text(JSON.stringify(await tools.router_read({trigger_id:\"" +
      context.trigger_id.to_string() +
      "\"})))"
    let eval_llm = @faux.FauxLLM()
    eval_llm.set_responses([
      @faux.faux_message(
        [@faux.faux_tool_call("codemode", { "code": eval_code })],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("read context")]),
    ])
    let eval_journal = @agent_session.InMemorySessionJournal()
    let eval_session = @router_agent.new_router_session(
      eval_llm,
      journal=eval_journal,
      vm_launcher=async fn() -> &@codemode.VmChannel {
        @router_agent.Sandbox(
          @json_process.spawn(group, "node", ["router_agent/sandbox.mjs"]),
        )
      },
      tools=eval_tools,
      identity=@channels.RouterName::parse("ds"),
      purpose="Browser compatibility",
    )
    eval_session.prompt([
      { content: [Text(@xml_prompt.eval_context(context_eval))], timestamp: 1, },
    ])
    let eval_snapshot = normalize_wall_time(
      @trajectory_snapshot.Snapshot::from_entries(
        eval_journal.get_entries(),
        system_prompt=eval_session.system_prompt(),
        tools=eval_session.tool_definitions(),
        hosted_tools=eval_session.hosted_tools(),
      ).to_yaml(),
    )
    inspect(
      eval_snapshot,
      content=(
        #|system_prompt: |
        #|  You are DS (@ds), the sole conversational identity for one Channel.
        #|
        #|  Routing:
        #|  Each Eval contains events from one Thread.
        #|  Ordinary discussion can pass silently. For noisy threads use mute. An explicit human request can authorize new work or a stop.
        #|  A human follow-up owned by a Ticket is not in Eval. An ownership notice allows only stop at the person's request.
        #|
        #|  Delegation:
        #|  Delegate investigations and implementation to Workers with accept. Use attach for a relevant follow-up within an existing Ticket's scope. A subscription supplies context only. Read linked tickets before attaching. Do not attach a handed-back Trigger back to the Ticket that released it. Answer simple questions yourself.
        #|
        #|  Replies:
        #|  You receive Worker final text and failures as events. Check the original request, intervening messages and current Ticket before replying. Summarize useful findings, preserve citations and ask for clarification if needed.
        #|  Only successful tool actions send replies or delegate work. End the turn when done. Your final text stays internal.
        #|
        #|  Guidelines:
        #|  - Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.
        #|
        #|  Channel purpose:
        #|  Browser compatibility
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
        #|  - user: |-
        #|      <eval id="3" thread="2">
        #|        <triggers>
        #|          <trigger id="3" kind="source_event" thread="2" human="true" addressed="true" required="true" time="2026-12-22 09:02:00+00">
        #|            <actor>alice</actor>
        #|            <trigger_text>支付超时仍复现</trigger_text>
        #|          </trigger>
        #|        </triggers>
        #|      </eval>
        #|
        #|  - assistant:
        #|      - tool_call: codemode
        #|        code: text(JSON.stringify(await tools.router_read({trigger_id:"3"})))
        #|
        #|  - tool_result: codemode
        #|    calls:
        #|      - router_read({"trigger_id":"3"}) -> ok
        #|    output: |-
        #|      Script completed
        #|      Wall time <elapsed> seconds
        #|      Output:
        #|
        #|      {"trigger_id":"3","kind":"source_event","text":"支付超时仍复现","owner":null,"handed_back_by":[],"evaluation":"eval","tickets":[{"id":"1","title":"Fix redirect after login","scope":"@ds 登录后一直跳到 /login，请修复","linked":true,"subscriptions":[{"thread":"2","kind":"context"},{"thread":"1","kind":"origin"}],"received":true,"owned":false,"handed_back":false}],"thread":[{"id":"3","text":"支付超时仍复现","actor":"alice"},{"id":"2","text":"支付页面偶发超时","actor":"alice"}]}
        #|
        #|  - assistant: read context
        #|
      ),
    )
    @orchestration.finish_eval(db, router, context_eval.id)

    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="login-redirect",
      event_key="follow-safari",
      content="Safari 上也会跳，确认下是不是同一个问题",
      is_human=true,
      actor=Some("alice"),
      occurred_at=Some("2026-12-22T09:05:00Z"),
    )
    let notice = @orchestration.next_notice(db, channel).unwrap()
    assert_eq(notice.trigger_id, follow.trigger_id)
    let notice_tools = @orchestrator_tools.for_notice(db, router, notice, "v1")
    inspect(
      snapshot_tool_catalog(notice_tools),
      content=(
        #|- name: router_read
        #|  description: Read the owned follow-up, Thread history, Tickets, subscriptions and delivery ownership. This Trigger is not in Eval; it belongs to a Ticket.
        #|  parameters: {"type":"object","properties":{"trigger_id":{"type":"string"}},"required":[],"additionalProperties":false}
        #|- name: router_route
        #|  description: An owned human follow-up belongs to Ticket 1. Accept, attach, ignore and mute are refused. Only stop at the person's request is allowed; stop needs a user-facing confirmation in reason.
        #|  parameters: {"type":"object","properties":{"action":{"type":"string","enum":["accept","attach","ignore","stop","mute"]},"trigger_id":{"type":"string"},"ticket_id":{"type":"string"},"reason":{"type":"string"}},"required":["action","reason"],"additionalProperties":false}
        #|
      ),
    )
    let notice_code = "const read=await tools.router_read({trigger_id:\"" +
      follow.trigger_id.to_string() +
      "\"});const refused=await tools.router_route({action:\"accept\",reason:\"try to route\"});const stopped=await tools.router_route({action:\"stop\",reason:\"先停掉登录跳转这个任务\",ticket_id:\"" +
      ticket.to_string() +
      "\"});text(JSON.stringify({read,refused,stopped}))"
    let notice_llm = @faux.FauxLLM()
    notice_llm.set_responses([
      @faux.faux_message(
        [@faux.faux_tool_call("codemode", { "code": notice_code })],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("handled notice")]),
    ])
    let notice_journal = @agent_session.InMemorySessionJournal()
    let notice_session = @router_agent.new_router_session(
      notice_llm,
      journal=notice_journal,
      vm_launcher=async fn() -> &@codemode.VmChannel {
        @router_agent.Sandbox(
          @json_process.spawn(group, "node", ["router_agent/sandbox.mjs"]),
        )
      },
      tools=notice_tools,
      identity=@channels.RouterName::parse("ds"),
      purpose="Browser compatibility",
    )
    notice_session.prompt([
      { content: [Text(@xml_prompt.owned_notice(notice))], timestamp: 2, },
    ])
    let notice_snapshot = normalize_wall_time(
      @trajectory_snapshot.Snapshot::from_entries(
        notice_journal.get_entries(),
        system_prompt=notice_session.system_prompt(),
        tools=notice_session.tool_definitions(),
        hosted_tools=notice_session.hosted_tools(),
      ).to_yaml(),
    )
    inspect(
      notice_snapshot,
      content=(
        #|system_prompt: |
        #|  You are DS (@ds), the sole conversational identity for one Channel.
        #|
        #|  Routing:
        #|  Each Eval contains events from one Thread.
        #|  Ordinary discussion can pass silently. For noisy threads use mute. An explicit human request can authorize new work or a stop.
        #|  A human follow-up owned by a Ticket is not in Eval. An ownership notice allows only stop at the person's request.
        #|
        #|  Delegation:
        #|  Delegate investigations and implementation to Workers with accept. Use attach for a relevant follow-up within an existing Ticket's scope. A subscription supplies context only. Read linked tickets before attaching. Do not attach a handed-back Trigger back to the Ticket that released it. Answer simple questions yourself.
        #|
        #|  Replies:
        #|  You receive Worker final text and failures as events. Check the original request, intervening messages and current Ticket before replying. Summarize useful findings, preserve citations and ask for clarification if needed.
        #|  Only successful tool actions send replies or delegate work. End the turn when done. Your final text stays internal.
        #|
        #|  Guidelines:
        #|  - Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.
        #|
        #|  Channel purpose:
        #|  Browser compatibility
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
        #|  - user: |-
        #|      <owned_followup notice="1" trigger="4" ticket="1" thread="1" time="2026-12-22 09:05:00+00">
        #|        <instruction>This human follow-up is owned by Ticket 1. Do not route it elsewhere. You may only stop the Ticket when the person explicitly asks to stop the work.</instruction>
        #|        <actor>alice</actor>
        #|        <message>Safari 上也会跳，确认下是不是同一个问题</message>
        #|      </owned_followup>
        #|
        #|  - assistant:
        #|      - tool_call: codemode
        #|        code: const read=await tools.router_read({trigger_id:"4"});const refused=await tools.router_route({action:"accept",reason:"try to route"});const stopped=await tools.router_route({action:"stop",reason:"先停掉登录跳转这个任务",ticket_id:"1"});text(JSON.stringify({read,refused,stopped}))
        #|
        #|  - tool_result: codemode
        #|    calls:
        #|      - router_read({"trigger_id":"4"}) -> ok
        #|      - router_route({"action":"accept","reason":"try to route"}) -> ok
        #|      - router_route({"action":"stop","reason":"先停掉登录跳转这个任务","ticket_id":"1"}) -> ok
        #|    output: |-
        #|      Script completed
        #|      Wall time <elapsed> seconds
        #|      Output:
        #|
        #|      {"read":{"trigger_id":"4","kind":"source_event","text":"Safari 上也会跳，确认下是不是同一个问题","owner":"1","handed_back_by":[],"evaluation":"owned","tickets":[{"id":"1","title":"Fix redirect after login","scope":"@ds 登录后一直跳到 /login，请修复","linked":true,"subscriptions":[{"thread":"2","kind":"context"},{"thread":"1","kind":"origin"}],"received":true,"owned":true,"handed_back":false}],"thread":[{"id":"4","text":"Safari 上也会跳，确认下是不是同一个问题","actor":"alice"},{"id":"1","text":"@ds 登录后一直跳到 /login，请修复","actor":"alice"}]},"refused":{"decision_id":null,"ticket_id":null,"stopped":false,"allowed_actions":["stop"],"message":"This owned follow-up can only be stopped at the person's request"},"stopped":{"decision_id":"6","ticket_id":"1","stopped":true}}
        #|
        #|  - assistant: handled notice
        #|
      ),
    )
    @orchestration.finish_notice(db, router, notice.id)
  })
}
