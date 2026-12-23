///|
fn normalize_servant_story(yaml : String) -> String {
  yaml
  .split("\n")
  .map(line => {
    if line.contains("Wall time") {
      line.split("Wall time").collect()[0] + "Wall time <elapsed> seconds"
    } else if line.contains("<context_started_at>") {
      line.split("<context_started_at>").collect()[0] +
      "<context_started_at>2026-12-22 09:00:00 UTC</context_started_at>"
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
fn servant_yaml(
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
async test "servant story snapshots one Ticket's request and Worker reply" (
  t : @test.Test,
) {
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
    let servant = @orchestration.ensure_servant(db, channel)
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let workers : Json = { "worker": "Fixes reported problems" }
    let make_session = (llm, journal, tools) => {
      @router_agent.new_servant_session(
        llm,
        journal~,
        tools~,
        vm_launcher=async fn() -> &@codemode.VmChannel {
          @router_agent.Sandbox(
            @json_process.spawn(group, "node", ["router_agent/sandbox.mjs"]),
          )
        },
        identity=@channels.ServantName::parse("ds"),
        purpose="Browser compatibility",
      )
    }
    t.write(
      "Servant story: one Ticket's life, from @ds request to Worker reply\n\n",
    )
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
    let batch = @orchestration.begin_batch(db, servant, request.thread_id).unwrap()
    let llm1 = @faux.FauxLLM()
    llm1.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "await tools.servant_route({action:\"create_ticket\",title:\"Fix redirect after login\",brief:\"@ds 登录后一直跳到 /login，请修复\",acknowledgement:\"收到，我来排查登录跳转\",worker:\"worker\"})",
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
      @orchestrator_tools.for_batch(db, queues, servant, batch, workers),
    )
    session1.prompt([
      { content: [Text(@xml_prompt.batch_context(batch))], timestamp: 1, },
    ])
    @orchestration.finish_batch(
      db,
      servant,
      batch.thread_id,
      batch.max_event_id,
    )
    t.write("=== 1. Servant creates a Ticket for a new request\n\n")
    t.write(normalize_servant_story(servant_yaml(journal1, session1)))
    t.write("\n\n")
    let ticket : Int64 = db
      .query_one("SELECT id FROM tickets WHERE channel_id=$1", params=[channel])
      .get(0)
    let assignment : Int64 = db
      .query_one("SELECT id FROM assignments WHERE ticket_id=$1", params=[
        ticket,
      ])
      .get(0)
    ignore(
      db.execute(
        (
          #|INSERT INTO events(channel_id,thread_id,kind,assignment_id,request_event_id,alias,occurred_at,content_snapshot)
          #|SELECT t.channel_id,e.thread_id,'worker_response',$2,e.id,'worker-report-1','2026-12-22T09:04:00Z','Redirect checked'
          #|FROM tickets t JOIN events e ON e.id=t.origin_event_id WHERE t.id=$1
        ),
        params=[ticket, assignment],
      ),
    )
    let worker_batch = @orchestration.begin_batch(
      db,
      servant,
      request.thread_id,
    ).unwrap()
    let llm2 = @faux.FauxLLM()
    llm2.set_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "const page = await tools.thread_read({thread_id:\"1\"})\nawait tools.servant_route({action:\"reply\",text:\"登录后的重定向已修复：根因是 session 过期时守卫把请求转回了 /login，已改为恢复原始目标页。\"})",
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
      @orchestrator_tools.for_batch(db, queues, servant, worker_batch, workers),
    )
    session2.prompt([
      {
        content: [Text(@xml_prompt.batch_context(worker_batch))],
        timestamp: 2,
      },
    ])
    @orchestration.finish_batch(
      db,
      servant,
      worker_batch.thread_id,
      worker_batch.max_event_id,
    )
    t.write("=== 2. Servant replies in the thread with the Worker result\n\n")
    t.write(normalize_servant_story(servant_yaml(journal2, session2)))
    t.write("\n")
    t.snapshot(filename="servant_story.txt")
  })
}
