///|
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
async test "worker story snapshots one Ticket's brief and report" (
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
    t.write("Worker story: one Ticket's brief and report\n\n")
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
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant, request.thread_id).unwrap()
    let accepted = @orchestration.route(
      db,
      servant,
      thread_id=batch.thread_id,
      event_id=request.event_id,
      @orchestration.CreateTicket(
        title="Fix redirect after login",
        brief=Some("@ds 登录后一直跳到 /login，请修复"),
        acknowledgement=Some("On it"),
      ),
      worker_name=Some("worker"),
    )
    @orchestration.finish_batch(
      db,
      servant,
      batch.thread_id,
      batch.max_event_id,
    )
    let assignment = accepted.assignment_id.unwrap()
    let events : Array[Json] = [
      {
        "id": request.event_id.to_string(),
        "kind": "source_event",
        "actor": "alice",
        "time": "2026-12-22T09:00:00Z",
        "human": true,
        "text": "@ds 登录后一直跳到 /login，请修复",
      },
    ]
    let brief = @xml_prompt.worker_task_prompt(
      assignment~,
      title="Fix redirect after login",
      channel_purpose="Browser compatibility",
      brief="@ds 登录后一直跳到 /login，请修复",
      events~,
      environment=Some({ "working_directory": "/work" }),
    )
    let journal = @agent_session.InMemorySessionJournal()
    let llm = @faux.FauxLLM()
    llm.set_responses([
      @faux.faux_message([
        @faux.faux_text(
          "已修复：auth.ts 的登录守卫在 session 过期时把请求转回了 /login，已改为恢复原始目标页并用回归测试覆盖。",
        ),
      ]),
    ])
    let session = @agent.new_worker_session(llm, journal~, cwd="/work", exec=async fn(
      _,
    ) {
      @async.sleep(0)
      fail("unexpected bash call")
    })
    session.prompt([{ content: [Text(brief)], timestamp: 1, }])
    t.write("=== 1. Worker receives the brief and reports\n\n")
    t.write(worker_yaml(journal, session))
    t.write("\n")
    t.snapshot(filename="worker_story.txt")
  })
}
