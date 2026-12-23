///|
/// Render one Worker session journal as deterministic YAML.
fn worker_yaml(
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
/// Claim one Ticket Input for an Assignment.
async fn claim_input(
  db : @database.DB,
  input_id : Int64,
  assignment : Int64,
) -> Unit {
  ignore(
    db.execute(
      "UPDATE inputs SET claimed_at=now(),claimed_by_assignment_id=$2 WHERE id=$1",
      params=[input_id, assignment],
    ),
  )
}

///|
/// Snapshot the Worker-side life of one Ticket: receiving the Brief, reading
/// the task, reporting, and handing back an out-of-scope follow-up.
async test "worker story snapshots one Ticket's life" (t : @test.Test) {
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
    t.write("Worker story: one Ticket's life, from Brief to report\n\n")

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
    let assignment = accepted.assignment_id.unwrap()
    let initial_input : Int64 = db
      .query_one("SELECT id FROM inputs WHERE ticket_id=$1 AND trigger_id=$2", params=[
        ticket,
        request.trigger_id,
      ])
      .get(0)
    claim_input(db, initial_input, assignment)
    let initial : Json = {
      "id": initial_input.to_string(),
      "kind": "trigger",
      "context": false,
      "owned": false,
      "state": "claimed",
      "trigger_id": request.trigger_id.to_string(),
      "thread_id": request.thread_id.to_string(),
      "content_ref": "input:" + initial_input.to_string(),
      "text": "@ds 登录后一直跳到 /login，请修复",
      "attachments": [],
    }
    let brief = @xml_prompt.worker_task_prompt(
      assignment~,
      title="Fix redirect after login",
      channel_purpose="Browser compatibility",
      mandate="@ds 登录后一直跳到 /login，请修复",
      inputs=[initial],
      environment=Some({ "working_directory": "/work" }),
    )
    let journal1 = @agent_session.InMemorySessionJournal()
    let llm1 = @faux.FauxLLM()
    llm1.set_responses([
      @faux.faux_message([
        @faux.faux_text(
          "已修复：auth.ts 的登录守卫在 session 过期时把请求转回了 /login，已改为恢复原始目标页并用回归测试覆盖。",
        ),
      ]),
    ])
    let tools1 = @orchestrator_tools.for_worker(db, None, assignment)
    let session1 = @agent.new_worker_session(
      llm1,
      journal=journal1,
      cwd="/work",
      extra_tools=tools1,
      exec=async fn(_) {
        @async.sleep(0)
        fail("unexpected bash call")
      },
    )
    session1.prompt([{ content: [Text(brief)], timestamp: 1, }])
    t.write("=== 2. Worker receives the Brief, reads the task and reports\n\n")
    t.write(worker_yaml(journal1, session1))
    t.write("\n\n")

    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="login-redirect",
      event_key="follow-registration-copy",
      content="@ds 顺便把注册页的文案也改一下",
      is_human=true,
      actor=Some("alice"),
      occurred_at=Some("2026-12-22T09:10:00Z"),
    )
    let owned_input : Int64 = db
      .query_one("SELECT id FROM inputs WHERE ticket_id=$1 AND trigger_id=$2", params=[
        ticket,
        follow.trigger_id,
      ])
      .get(0)
    claim_input(db, owned_input, assignment)
    let owned : Json = {
      "id": owned_input.to_string(),
      "kind": "trigger",
      "context": false,
      "owned": true,
      "state": "claimed",
      "trigger_id": follow.trigger_id.to_string(),
      "thread_id": follow.thread_id.to_string(),
      "content_ref": "input:" + owned_input.to_string(),
      "text": "@ds 顺便把注册页的文案也改一下",
      "attachments": [],
    }
    let followup_brief = @xml_prompt.worker_task_prompt(
      assignment~,
      title="Fix redirect after login",
      channel_purpose="Browser compatibility",
      mandate="@ds 登录后一直跳到 /login，请修复",
      inputs=[owned],
      environment=Some({ "working_directory": "/work" }),
    )
    let journal2 = @agent_session.InMemorySessionJournal()
    let llm2 = @faux.FauxLLM()
    llm2.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("worker_handback", {
            "input_id": owned_input.to_string(),
            "reason": "注册页文案不属于登录跳转修复范围",
          }),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([
        @faux.faux_text("这条请求超出工单范围，已交回。"),
      ]),
    ])
    let tools2 = @orchestrator_tools.for_worker(db, None, assignment)
    let session2 = @agent.new_worker_session(
      llm2,
      journal=journal2,
      cwd="/work",
      extra_tools=tools2,
      exec=async fn(_) {
        @async.sleep(0)
        fail("unexpected bash call")
      },
    )
    session2.prompt([{ content: [Text(followup_brief)], timestamp: 2, }])
    t.write("=== 5. Worker hands back an out-of-scope follow-up\n\n")
    t.write(worker_yaml(journal2, session2))
    t.write("\n")
    t.snapshot(filename="worker_story.txt")
  })
}
