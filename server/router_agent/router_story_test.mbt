///|
/// Replace run-varying output with stable placeholders: codemode wall time
/// and timestamps taken from the database clock instead of the story's fixed
/// 2026-12-22 event times.
fn normalize_story(yaml : String) -> String {
  yaml
  .split("\n")
  .map(line => {
    if line.contains("Wall time") {
      line.split("Wall time").collect()[0] + "Wall time <elapsed> seconds"
    } else if line.contains("time=\"") && !line.contains("time=\"2026-12-22") {
      line.split("time=\"").collect()[0] + "time=\"<now>\">"
    } else {
      line
    }
  })
  .collect()
  .join("\n")
}

///|
/// Render one Router session journal as deterministic YAML.
fn router_yaml(
  journal : &@agent_session.SessionJournal,
  session : @agent_session.AgentSession,
) -> String raise {
  @trajectory_snapshot.Snapshot::from_entries(
    journal.get_entries(),
    system_prompt=session.system_prompt(),
    tools=session.tool_definitions(),
    hosted_tools=session.hosted_tools(),
  ).to_yaml()
}

///|
/// A scripted Worker that reports a fixed result for one Assignment.
priv struct StoryWorker {
  db : @database.DB
}

///|
impl @worker_scheduler.Agent for StoryWorker with fn run(self, turn) {
  let journal = @session_journal.PostgresSessionJournal::open(
    self.db,
    turn.session,
  )
  let llm = @faux.FauxLLM()
  llm.set_responses([@faux.faux_message([@faux.faux_text("Redirect checked")])])
  let session = @agent.new_worker_session(llm, journal~, cwd="/tmp", exec=async fn(
    _,
  ) {
    @async.sleep(0)
    fail("unexpected bash call")
  })
  let prompt = @xml_prompt.worker_task_prompt(
    assignment=turn.assignment,
    title=turn.title,
    channel_purpose=turn.purpose,
    mandate=turn.scope,
    inputs=turn.inputs,
  )
  session.prompt([{ content: [Text(prompt)], timestamp: @env.now(), }])
  "Redirect checked"
}

///|
/// Snapshot the Router-side life of one Ticket: accepting a request, replying
/// with the Worker's result, learning an owned follow-up, and re-routing a
/// handed-back follow-up.
async test "router story snapshots one Ticket's life" (t : @test.Test) {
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
    db.batch_execute(@fs.read_file("../migrations/dschat/schema.sql").text())
    let channel = @channels.create_channel(
      db,
      channel_alias="team",
      name="Team",
    )
    ignore(
      db.execute(
        "INSERT INTO channel_worker_grants(channel_id,worker_name,description) VALUES($1,'worker','Fixes reported problems')",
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
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let workers : Json = { "worker": "Fixes reported problems" }
    let make_session = (llm, journal, tools) => {
      @router_agent.new_router_session(
        llm,
        journal~,
        tools~,
        vm_launcher=async fn() -> &@codemode.VmChannel {
          @router_agent.Sandbox(
            @json_process.spawn(group, "node", ["router_agent/sandbox.mjs"]),
          )
        },
        identity=@channels.RouterName::parse("ds"),
        purpose="Browser compatibility",
      )
    }
    t.write("Router story: one Ticket's life, from @ds request to reply\n\n")

    ignore(
      @orchestration.ingest(
        db,
        source_id=source,
        thread_key="login-redirect",
        event_key="root",
        content="@ds 登录后一直跳到 /login，请修复",
        is_human=true,
        actor=Some("alice"),
        addressed=Some(Mention),
        occurred_at=Some("2026-12-22T09:00:00Z"),
      ),
    )
    let eval1 = @orchestration.begin_eval(db, router, policy_version="v1").unwrap()
    let facts1 = @orchestration.eval_facts(db, eval1)
    let llm1 = @faux.FauxLLM()
    llm1.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "await tools.router_route({action:\"accept\",title:\"Fix redirect after login\",acknowledgement:\"收到，我来排查登录跳转\",worker:\"worker\"})",
          }),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("accepted")]),
    ])
    let journal1 = @agent_session.InMemorySessionJournal()
    let session1 = make_session(
      llm1,
      journal1,
      @orchestrator_tools.for_eval(db, queues, router, eval1, workers),
    )
    session1.prompt([
      {
        content: [Text(@xml_prompt.eval_context(eval1, facts=facts1))],
        timestamp: 1,
      },
    ])
    @orchestration.finish_eval(db, router, eval1.id)
    t.write("=== 1. Router accepts a new request\n\n")
    t.write(normalize_story(router_yaml(journal1, session1)))
    t.write("\n\n")
    let ticket : Int64 = db
      .query_one("SELECT id FROM tickets WHERE channel_id=$1", params=[channel])
      .get(0)
    let assignment : Int64 = db
      .query_one("SELECT id FROM assignments WHERE ticket_id=$1", params=[
        ticket,
      ])
      .get(0)

    let dispatch = @tasks.Worker::new(
      store=queue,
      queue_name=@jobs.worker_queue("worker"),
      tasks=[
        @worker_scheduler.handler(db, queues, { "worker": StoryWorker::{ db, } }),
      ],
    )
    assert_true(
      @async.with_timeout(10000, () => dispatch.run_once()),
      msg="dispatch",
    )
    let eval2 = @orchestration.begin_eval(db, router, policy_version="v1").unwrap()
    let facts2 = @orchestration.eval_facts(db, eval2)
    let llm2 = @faux.FauxLLM()
    llm2.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "const page = await tools.thread_read({thread_id:\"1\"})\nawait tools.router_reply({text:\"登录后的重定向已修复：根因是 session 过期时守卫把请求转回了 /login，已改为恢复原始目标页。\"})",
          }),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("replied")]),
    ])
    let journal2 = @agent_session.InMemorySessionJournal()
    let session2 = make_session(
      llm2,
      journal2,
      @orchestrator_tools.for_eval(db, queues, router, eval2, workers),
    )
    session2.prompt([
      {
        content: [Text(@xml_prompt.eval_context(eval2, facts=facts2))],
        timestamp: 2,
      },
    ])
    @orchestration.finish_eval(db, router, eval2.id)
    t.write("=== 3. Router replies in the thread with the Worker's result\n\n")
    t.write(normalize_story(router_yaml(journal2, session2)))
    t.write("\n\n")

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
    let llm3 = @faux.FauxLLM()
    llm3.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "const refused = await tools.router_route({action:\"accept\",reason:\"try to route it\"})\nconst trigger = await tools.trigger_read({trigger_id:\"\{follow.trigger_id}\"})\ntext(JSON.stringify({refused,trigger}))",
          }),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("noted")]),
    ])
    let journal3 = @agent_session.InMemorySessionJournal()
    let session3 = make_session(
      llm3,
      journal3,
      @orchestrator_tools.for_notice(db, router, notice, "v1"),
    )
    session3.prompt([
      { content: [Text(@xml_prompt.owned_notice(notice))], timestamp: 3, },
    ])
    @orchestration.finish_notice(db, router, notice.id)
    t.write("=== 4. Router learns the follow-up is owned by the Ticket\n\n")
    t.write(normalize_story(router_yaml(journal3, session3)))
    t.write("\n\n")

    let out_of_scope = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="login-redirect",
      event_key="follow-registration-copy",
      content="@ds 顺便把注册页的文案也改一下",
      is_human=true,
      actor=Some("alice"),
      addressed=Some(Mention),
      occurred_at=Some("2026-12-22T09:10:00Z"),
    )
    let owned_input : Int64 = db
      .query_one("SELECT id FROM inputs WHERE ticket_id=$1 AND trigger_id=$2", params=[
        ticket,
        out_of_scope.trigger_id,
      ])
      .get(0)
    ignore(
      db.execute(
        "UPDATE inputs SET claimed_at=now(),claimed_by_assignment_id=$2 WHERE id=$1",
        params=[owned_input, assignment],
      ),
    )
    ignore(
      @orchestration.handback(
        db,
        assignment_id=assignment,
        input_id=owned_input,
        reason="注册页文案不属于登录跳转修复范围",
        queues=Some(queues),
      ),
    )
    let eval3 = @orchestration.begin_eval(db, router, policy_version="v1").unwrap()
    let facts3 = @orchestration.eval_facts(db, eval3)
    assert_eq(eval3.triggers.length(), 1)
    let llm4 = @faux.FauxLLM()
    llm4.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "await tools.router_route({action:\"accept\",title:\"Update registration copy\",acknowledgement:\"文案修改我来处理\",worker:\"worker\"})",
          }),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("accepted")]),
    ])
    let journal4 = @agent_session.InMemorySessionJournal()
    let session4 = make_session(
      llm4,
      journal4,
      @orchestrator_tools.for_eval(db, queues, router, eval3, workers),
    )
    session4.prompt([
      {
        content: [Text(@xml_prompt.eval_context(eval3, facts=facts3))],
        timestamp: 4,
      },
    ])
    @orchestration.finish_eval(db, router, eval3.id)
    t.write("=== 5. Router re-routes the follow-up the Worker handed back\n\n")
    t.write(normalize_story(router_yaml(journal4, session4)))
    t.write("\n")
    t.snapshot(filename="router_story.txt")
  })
}
