///|
async fn run_job(
  worker : @tasks.Worker,
  db : @database.DB,
  task_name : String,
) -> Unit {
  assert_true(
    @async.with_timeout(10000, () => worker.run_once()),
    msg=task_name,
  )
  let row = db.query_one(
    "SELECT status,errors::text FROM dschat_tasks WHERE task_name=$1 ORDER BY started_at DESC NULLS LAST, enqueued_at DESC, id DESC LIMIT 1",
    params=[task_name],
  )
  assert_eq((row.get(0) : String), "successful", msg=(row.get(1) : String))
}

///|
priv struct CapturingLLM {
  inner : @faux.FauxLLM
  prompts : Array[String]
  mut observe : (async () -> Unit)?
}

///|
impl @agent_loop.LLM for CapturingLLM with fn generate(
  self : CapturingLLM,
  ctx : @agent_loop.Context,
  sink~ : async (@agent_loop.GenerationEvent) -> Unit,
) -> @agent_loop.AssistantMessage {
  self.prompts.push(ctx.system_prompt)
  if self.observe is Some(observe) {
    observe()
  }
  self.inner.generate(ctx, sink~)
}

///|
priv struct ScriptedWorker {
  db : @database.DB
}

///|
impl @worker_scheduler.Agent for ScriptedWorker with fn run(self, turn) {
  let input_text = match turn.inputs {
    [Object(fields), ..] =>
      match fields.get("text") {
        Some(String(text)) => text
        _ => ""
      }
    _ => ""
  }
  let output = match turn.scope {
    "@ds quick check" => "All clear"
    "@ds investigate" => "Private diagnostic"
    "@ds fix the redirect" =>
      if input_text.contains("Also check Safari") {
        "Safari checked"
      } else {
        "Redirect checked"
      }
    _ => "done"
  }
  let journal = @session_journal.PostgresSessionJournal::open(
    self.db,
    turn.session,
  )
  let llm = @faux.FauxLLM()
  llm.set_responses([@faux.faux_message([@faux.faux_text(output)])])
  let session = @agent.new_worker_session(llm, journal~, cwd="/tmp", exec=async fn(
    _,
  ) {
    @async.sleep(0)
    fail("unexpected bash call")
  })
  @memory.attach(self.db, session, turn.channel, turn.session)
  let prompt = @xml_prompt.worker_task_prompt(
    assignment=turn.assignment,
    title=turn.title,
    channel_purpose=turn.purpose,
    mandate=turn.scope,
    inputs=turn.inputs,
  )
  session.prompt([{ content: [Text(prompt)], timestamp: @env.now(), }])
  if turn.scope == "@ds investigate" {
    raise @worker_scheduler.WorkerStopped("Worker stopped: error")
  }
  output
}

///|
async test "DS handles Worker outcomes and routes a follow-up and stop in the same Thread" {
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
    let users =
      #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES ('a','Alice','alice@example.test',true)
    ignore(db.execute(users))
    let channel = @chat.create_channel(db, "a", "team")
    @chat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "worker": { "add": true } } },
      catalog={
        "worker": {
          snapshot: { "environment": "local" },
          channel_managed: true,
        },
      },
    )
    @chat.update_settings(db, "a", channel, {
      "purpose": "Browser compatibility",
    })
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let ingest = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @source.handler(db, queues=Some(queues)),
    ])
    let prompts : Array[String] = []
    let llm = CapturingLLM::{ inner: @faux.FauxLLM(), prompts, observe: None, }
    let accept =
      #|const context = await tools.orchestrator_read({})
      #|if (context.thread[0].text !== "@ds fix the redirect") throw Error("missing trigger")
      #|await tools.orchestrator_route({action:"accept",title:"Redirect",acknowledgement:"On it"})
    let stop =
      #|const context = await tools.orchestrator_read({})
      #|await tools.orchestrator_route({action:"stop",ticket_id:context.tickets[0].id,reason:"Stopped by Alice"})
    let response =
      #|const {text}=await tools.orchestrator_read({})
      #|await tools.orchestrator_reply({text:"DS: "+text})
    let attach =
      #|const {tickets}=await tools.orchestrator_read({})
      #|await tools.orchestrator_route({action:"attach",ticket_id:tickets.find(t=>t.linked).id})
    for
      code in [
        accept, response, attach, response, stop, "await tools.orchestrator_reply({text:'Hello'})",
      ] {
      llm.inner.append_responses([
        @faux.faux_message(
          [@faux.faux_tool_call("codemode", { "code": code })],
          stop_reason=ToolUse,
        ),
        @faux.faux_message([@faux.faux_text("done")]),
      ])
    }
    let route = @tasks.Worker::new(store=queue, queue_name=@jobs.router_queue, tasks=[
      @router_agent.handler(
        db,
        queues,
        llm,
        progress=Some(@agent_reaction.sink()),
      ),
    ])
    let agent = ScriptedWorker::{ db, }
    let dispatch = @tasks.Worker::new(
      store=queue,
      queue_name=@jobs.worker_queue("worker"),
      tasks=[@worker_scheduler.handler(db, queues, { "worker": agent })],
    )
    ignore(@chat.post(db, queue, "a", channel, "ordinary conversation"))
    run_job(ingest, db, @chat.created.name)
    assert_false(route.run_once())
    let root = @chat.post(db, queue, "a", channel, "@ds fix the redirect")
    run_job(ingest, db, @chat.created.name)
    run_job(route, db, @jobs.evaluate.name)
    assert_eq(
      db
      .query_all(
        "SELECT DISTINCT queue_name FROM dschat_tasks WHERE task_name=$1",
        params=[@chat.created.name],
      )
      .map(row => (row.get(0) : String)),
      ["chat"],
    )
    assert_eq(
      db
      .query_all(
        "SELECT DISTINCT queue_name FROM dschat_tasks WHERE task_name=$1",
        params=[@jobs.evaluate.name],
      )
      .map(row => (row.get(0) : String)),
      ["router"],
    )
    assert_eq(
      db
      .query_all(
        "SELECT DISTINCT queue_name FROM dschat_tasks WHERE task_name=$1",
        params=[@jobs.dispatch.name],
      )
      .map(row => (row.get(0) : String)),
      ["worker:worker"],
    )
    match prompts.last() {
      Some(prompt) =>
        assert_true(prompt.contains("Channel purpose:\nBrowser compatibility"))
      None => fail("router did not call the model")
    }
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "On it", .. }],
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM dschat_message_reactions WHERE message_id=$1 AND actor_type='agent' AND actor_id='ds' AND emoji='✅'",
          params=[root],
        )
        .get(0) : Int64),
      1L,
    )
    assert_true(
      @chat.messages(db, "a", channel) is [{ "progress": Null, .. }, ..],
    )
    @chat.update_settings(db, "a", channel, { "showProgress": true })
    assert_true(
      @chat.messages(db, "a", channel) is [{ "progress": "forwarded", .. }, ..],
    )
    run_job(dispatch, db, @jobs.dispatch.name)
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM inputs WHERE delivered_at IS NOT NULL")
        .get(0) : Int64),
      1L,
    )
    assert_true(
      @chat.messages(db, "a", channel) is [{ "progress": "forwarded", .. }, ..],
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM outbox_messages WHERE status='pending'",
        )
        .get(0) : Int64),
      0,
    )
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "DS: Redirect checked", .. }, _],
    )
    let recovered = db
      .query_all(
        "SELECT content FROM memory_raw_logs WHERE session_key LIKE 'worker-%' AND role='user'",
      )
      .map(row => (row.get(0) : String))
    assert_eq(
      recovered
      .filter(content => content.contains("@ds fix the redirect"))
      .length(),
      1,
    )
    assert_true(
      @chat.messages(db, "a", channel) is [{ "progress": "forwarded", .. }, ..],
    )
    ignore(
      @chat.post(db, queue, "a", channel, "Also check Safari", root=Some(root)),
    )
    run_job(ingest, db, @chat.created.name)
    assert_false(route.run_once())
    assert_false(dispatch.run_once())
    @async.sleep(3100)
    run_job(route, db, @jobs.evaluate.name)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "Also check Safari", "reactions": [], .. }, ..],
    )
    run_job(dispatch, db, @jobs.dispatch.name)
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM inputs WHERE delivered_at IS NOT NULL")
        .get(0) : Int64),
      2L,
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM outbox_messages WHERE status='pending'",
        )
        .get(0) : Int64),
      0,
    )
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "DS: Safari checked", .. }, _, _, _],
    )
    ignore(
      @chat.post(
        db,
        queue,
        "a",
        channel,
        "@ds stop the redirect work",
        root=Some(root),
      ),
    )
    run_job(ingest, db, @chat.created.name)
    run_job(route, db, @jobs.evaluate.name)
    run_job(dispatch, db, @jobs.dispatch.name)
    assert_eq(
      (
        db
        .query_one("SELECT status FROM agent_sessions WHERE role='worker'")
        .get(0) : String),
      "ended",
    )
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "Stopped by Alice", .. }, ..],
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM triggers WHERE kind='worker_response' AND source_id IS NULL",
        )
        .get(0) : Int64),
      2,
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM outbox_messages o JOIN agent_sessions s ON o.agent_session_id=s.id WHERE s.role='router'",
        )
        .get(0) : Int64),
      4,
    )
    assert_true(
      @chat.messages(db, "a", channel) is [{ "progress": "stopped", .. }, ..],
    )
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [
        _,
        {
          "content": "@ds stop the redirect work",
          "reactions": [{ "emoji": "✅", .. }],
          ..
        },
        ..,
      ],
    )
    let question = @chat.post(db, queue, "a", channel, "@ds hello")
    run_job(ingest, db, @chat.created.name)
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(question))
      is [{ "content": "Hello", .. }],
    )
    assert_eq((db.query_one("SELECT count(*) FROM tickets").get(0) : Int64), 1)
    assert_true(
      @chat.messages(db, "a", channel, message=Some(question))
      is [{ "progress": "complete", "reactions": [{ "emoji": "✅", .. }], .. }],
    )
    for _ in 0..<2 {
      llm.inner.append_responses([@faux.faux_message([@faux.faux_text("done")])])
    }
    ignore(@chat.post(db, queue, "a", channel, "@ds omitted"))
    run_job(ingest, db, @chat.created.name)
    run_job(route, db, @jobs.evaluate.name)
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM decisions WHERE kind='unavailable'")
        .get(0) : Int64),
      1,
    )
    llm.inner.append_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "await tools.orchestrator_route({action:'accept',title:'Investigation',acknowledgement:'Checking'})",
          }),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    assert_true(
      @chat.messages(db, "a", channel)
      is [
        { "progress": "failed", "reactions": [{ "emoji": "❌", .. }], .. },
        ..,
      ],
    )
    let investigation = @chat.post(db, queue, "a", channel, "@ds investigate")
    run_job(ingest, db, @chat.created.name)
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    run_job(dispatch, db, @jobs.dispatch.name)
    assert_true(
      @chat.messages(db, "a", channel) is [{ "progress": "forwarded", .. }, ..],
    )
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM triggers WHERE kind='worker_failed'")
        .get(0) : Int64),
      1,
    )
    let failure_id : Int64 = db
      .query_one("SELECT id FROM triggers WHERE kind='worker_failed'")
      .get(0)
    let failure_reply =
      $|const {text}=await tools.orchestrator_read({trigger_id:"\{failure_id}"})
      $|await tools.orchestrator_reply({trigger_id:"\{failure_id}",text:"DS: "+text})
    llm.inner.append_responses([
      @faux.faux_message(
        [@faux.faux_tool_call("codemode", { "code": failure_reply })],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    let observed : Array[Json] = []
    llm.observe = Some(() => {
      observed.push(
        @chat.messages(db, "a", channel, message=Some(investigation))[0],
      )
    })
    run_job(route, db, @jobs.evaluate.name)
    llm.observe = None
    assert_true(
      observed
      is [
        { "activity": "working", "reactions": [{ "emoji": "✅", .. }], .. },
        ..,
      ],
    )
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(investigation))
      is [{ "content": "DS: Worker could not complete this request.", .. }, _],
    )
    assert_true(
      @chat.messages(db, "a", channel, message=Some(investigation))
      is [
        {
          "progress": "forwarded",
          "activity": Null,
          "reactions": [{ "emoji": "✅", .. }],
          ..
        },
      ],
    )
    let other = @chat.post(db, queue, "a", channel, "@ds other question")
    run_job(ingest, db, @chat.created.name)
    let question_id : Int64 = db
      .query_one(
        "SELECT id FROM triggers WHERE content_snapshot='@ds other question'",
      )
      .get(0)
    let question_reply =
      $|await tools.orchestrator_reply({trigger_id:"\{question_id}",text:"Other answer"})
    llm.inner.append_responses([
      @faux.faux_message(
        [@faux.faux_tool_call("codemode", { "code": question_reply })],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(other))
      is [{ "content": "Other answer", .. }],
    )
    let quick = @chat.post(db, queue, "a", channel, "@ds quick check")
    for
      code in [
        "await tools.orchestrator_route({action:'accept',title:'Quick check',acknowledgement:'Checking'})",
        response,
      ] {
      llm.inner.append_responses([
        @faux.faux_message(
          [@faux.faux_tool_call("codemode", { "code": code })],
          stop_reason=ToolUse,
        ),
        @faux.faux_message([@faux.faux_text("done")]),
      ])
    }
    run_job(ingest, db, @chat.created.name)
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    run_job(dispatch, db, @jobs.dispatch.name)
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(quick))
      is [{ "content": "DS: All clear", .. }, _],
    )
    let sink = @agent_reaction.sink()
    let locator = quick.to_string()
    sink.update(db, channel, "ds", locator, false, [
      { message: locator, addressed: true, progress: Some(NoReply), },
    ])
    assert_true(
      @chat.messages(db, "a", channel, message=Some(quick))
      is [{ "progress": "no_reply", "reactions": [{ "emoji": "❌", .. }], .. }],
    )
    sink.update(db, channel, "ds", locator, true, [
      { message: locator, addressed: true, progress: Some(Processing), },
    ])
    assert_true(
      @chat.messages(db, "a", channel, message=Some(quick))
      is [{ "activity": "working", "reactions": [{ "emoji": "👀", .. }], .. }],
    )
    sink.update(db, channel, "ds", locator, false, [
      { message: locator, addressed: true, progress: Some(Complete), },
    ])
    assert_true(
      @chat.messages(db, "a", channel, message=Some(quick))
      is [{ "activity": Null, "reactions": [{ "emoji": "✅", .. }], .. }],
    )
    ignore(
      db.execute(
        "UPDATE dschat_message_progress SET typing=true WHERE message_id=$1",
        params=[root],
      ),
    )
    ignore(@chat.messages(db, "a", channel))
    ignore(
      db.execute(
        "INSERT INTO dschat_message_reactions(message_id,actor_type,actor_id,emoji) VALUES ($1,'agent','ghost','👀')",
        params=[root],
      ),
    )
    ignore(@chat.messages(db, "a", channel))
    assert_eq(
      (
        db
        .query_one(
          "SELECT typing FROM dschat_message_progress WHERE message_id=$1",
          params=[root],
        )
        .get(0) : Bool),
      false,
      msg="stale typing outside the active set must clear",
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM dschat_message_reactions WHERE actor_type='agent' AND emoji='👀'",
        )
        .get(0) : Int64),
      0L,
      msg="stale agent eyes outside the active set must clear",
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM dschat_message_reactions WHERE message_id=$1 AND actor_type='agent' AND actor_id='ds' AND emoji='✅'",
          params=[root],
        )
        .get(0) : Int64),
      1L,
      msg="terminal verdicts survive presence verification",
    )
  })
}

///|
async test "Router and Worker sessions are mirrored into Channel memory" {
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
    let users =
      #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES ('a','Alice','alice@example.test',true)
    ignore(db.execute(users))
    let channel = @chat.create_channel(db, "a", "team")
    @chat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "worker": { "add": true } } },
      catalog={
        "worker": {
          snapshot: { "environment": "local" },
          channel_managed: true,
        },
      },
    )
    @chat.update_settings(db, "a", channel, { "purpose": "Memory capture" })
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let ingest = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @source.handler(db, queues=Some(queues)),
    ])
    let llm = @faux.FauxLLM()
    let accept =
      #|const context = await tools.orchestrator_read({})
      #|if (context.thread[0].text !== "@ds investigate") throw Error("missing trigger")
      #|const recalled = await tools.memory_search_logs({query:"investigate"})
      #|if (!recalled.results) throw Error("missing memory results")
      #|await tools.wiki_write({name:"investigation.md",content:"# Investigation\nThe user asked to investigate. Progress: 50% done."})
      #|await tools.orchestrator_route({action:"accept",title:"Investigation "+recalled.results.length,acknowledgement:"Checking"})
    llm.append_responses([
      @faux.faux_message(
        [@faux.faux_tool_call("codemode", { "code": accept })],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    let route = @tasks.Worker::new(store=queue, queue_name=@jobs.router_queue, tasks=[
      @router_agent.handler(
        db,
        queues,
        llm,
        progress=Some(@agent_reaction.sink()),
      ),
    ])
    let agent = ScriptedWorker::{ db, }
    let dispatch = @tasks.Worker::new(
      store=queue,
      queue_name=@jobs.worker_queue("worker"),
      tasks=[@worker_scheduler.handler(db, queues, { "worker": agent })],
    )
    ignore(@chat.post(db, queue, "a", channel, "@ds investigate"))
    run_job(ingest, db, @chat.created.name)
    run_job(route, db, @jobs.evaluate.name)
    run_job(dispatch, db, @jobs.dispatch.name)
    let failure_id : Int64 = db
      .query_one("SELECT id FROM triggers WHERE kind='worker_failed'")
      .get(0)
    let failure_reply =
      $|const {text}=await tools.orchestrator_read({trigger_id:"\{failure_id}"})
      $|await tools.orchestrator_reply({trigger_id:"\{failure_id}",text:"DS: "+text})
    llm.append_responses([
      @faux.faux_message(
        [@faux.faux_tool_call("codemode", { "code": failure_reply })],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    run_job(route, db, @jobs.evaluate.name)
    @source.deliver(db)
    let has = fn(
      rows : Array[(String, String)],
      role : String,
      needle : String,
    ) -> Bool {
      for entry in rows {
        let (row_role, content) = entry
        if row_role == role && content.contains(needle) {
          return true
        }
      }
      false
    }
    let router_rows = db
      .query_all(
        "SELECT role, content FROM memory_raw_logs WHERE session_key LIKE 'router-%' ORDER BY id",
      )
      .map(row => ((row.get(0) : String), (row.get(1) : String)))
    assert_true(has(router_rows, "user", "@ds investigate"))
    assert_true(has(router_rows, "toolResult", ""))
    assert_true(has(router_rows, "assistant", "done"))
    let worker_rows = db
      .query_all(
        "SELECT role, content FROM memory_raw_logs WHERE session_key LIKE 'worker-%' ORDER BY id",
      )
      .map(row => ((row.get(0) : String), (row.get(1) : String)))
    assert_true(has(worker_rows, "user", "@ds investigate"))
    assert_true(has(worker_rows, "assistant", "Private diagnostic"))
    assert_eq(
      (db.query_one("SELECT title FROM tickets").get(0) : String),
      "Investigation 1",
    )
    guard db.query_opt(
        "SELECT content FROM memory_wiki_files WHERE channel_id=$1 AND name='investigation.md'",
        params=[channel],
      )
      is Some(row) else {
      fail("Expected the Router to maintain the wiki index")
    }
    assert_true((row.get(0) : String).contains("# Investigation"))
  })
}
