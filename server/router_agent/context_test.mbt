///|
priv struct RecallModel {
  inner : @faux.FauxLLM
  prompts : Array[String]
  previews : Array[String]
}

///|
impl @agent_loop.LLM for RecallModel with fn generate(
  self : RecallModel,
  ctx : @agent_loop.Context,
  sink~ : async (@agent_loop.GenerationEvent) -> Unit,
) -> @agent_loop.AssistantMessage {
  let history = ctx.messages.map(m => m.to_json().stringify()).join("\n")
  if ctx.tools.is_empty() && ctx.hosted_tools.is_empty() {
    self.previews.push(history)
    if self.previews.length() == 2 {
      fail("note unavailable")
    }
    return @faux.faux_message([@faux.faux_text("handoff-marker")])
  }
  if ctx.messages.last() is Some(User(_)) {
    self.prompts.push(history)
  }
  let response = self.inner.generate(ctx, sink~)
  let usage : @agent_loop.Usage = {
    input: 262144,
    output: 10,
    cache_read: 0,
    cache_write: 0,
    cache_write_1h: None,
    reasoning: None,
    total_tokens: 262154,
    cost: {
      input: 0.0,
      output: 0.0,
      cache_read: 0.0,
      cache_write: 0.0,
      total: 0.0,
    },
  }
  { ..response, usage: Some(usage), }
}

///|
async test "Router hands off to a fresh window and handles the next request even when notes fail" {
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
    ignore(
      db.execute(
        "INSERT INTO \"user\"(id,name,email,\"emailVerified\") VALUES ('a','Alice','alice@example.test',true)",
      ),
    )
    let channel = @chat.create_channel(db, "a", "team")
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let ingest = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @source.handler(db, queues=Some(queues)),
    ])
    let llm = RecallModel::{
      inner: @faux.FauxLLM(),
      prompts: [],
      previews: [],
    }
    @memory.log(db, channel, "past", "user", "retained-reference")
    for i in 1..<=10 {
      let code = (if i == 1 {
          "store('kept',42); await tools.memory_search_logs({query:'retained'});"
        } else {
          "if(load('kept') !== 42) throw Error('lost state');"
        }) +
        "await tools.orchestrator_reply({text:'ack'})"
      let output = if i == 9 {
        "large-marker" + "x".repeat(60000)
      } else if i >= 6 {
        "x".repeat(20000)
      } else {
        "done"
      }
      llm.inner.append_responses([
        @faux.faux_message(
          [@faux.faux_tool_call("codemode", { "code": code })],
          stop_reason=ToolUse,
        ),
        @faux.faux_message([@faux.faux_text(output)]),
      ])
      let route = @tasks.Worker::new(
        store=queue,
        queue_name=@jobs.router_queue,
        tasks=[@router_agent.handler(db, queues, llm)],
      )
      ignore(@chat.post(db, queue, "a", channel, "@ds request-\{i}"))
      run_job(ingest, db, @chat.created.name)
      run_job(route, db, @jobs.evaluate.name)
    }
    let history =
      #|SELECT s.id,s.status,count(e.id)
      #|FROM agent_sessions s LEFT JOIN evals e ON e.router_session_id=s.id AND e.status='completed'
      #|WHERE s.channel_id=$1 AND s.role='router' GROUP BY s.id ORDER BY s.id
    let sessions = db.query_all(history, params=[channel])
    assert_eq(sessions.length(), 7)
    for i, row in sessions {
      let id : Int64 = row.get(0)
      assert_eq((row.get(1) : String), if i == 6 { "idle" } else { "ended" })
      assert_eq((row.get(2) : Int64), if i == 0 { 4L } else { 1L })
      let journal = @session_journal.PostgresSessionJournal::open(db, id)
      assert_true(!journal.get_entries().is_empty())
    }
    assert_eq(llm.prompts.length(), 10)
    assert_eq(llm.previews.length(), 6)
    assert_true(llm.prompts[0].contains("context_started_at"))
    assert_true(
      llm.previews[0].contains("request-1") &&
      llm.previews[0].contains("request-5"),
    )
    assert_true(llm.prompts[4].contains("handoff-marker"))
    assert_true(llm.prompts[4].contains("retained-reference"))
    assert_true(llm.prompts[8].contains("request-7"))
    assert_false(llm.prompts[8].contains("request-6"))
    assert_true(
      llm.prompts[9].contains("large-marker") &&
      llm.prompts[9].contains("request-9"),
    )
    assert_false(llm.prompts[9].contains("request-8"))
    assert_false(llm.prompts[4].contains("request-1"))
    assert_true(llm.prompts[4].contains("request-2"))
    assert_false(llm.prompts[5].contains("handoff-marker"))
    assert_false(llm.prompts[5].contains("request-2"))
    assert_true(
      llm.prompts[5].contains("request-3") &&
      llm.prompts[5].contains("request-6"),
    )
    assert_eq(
      (db.query_one("SELECT count(*) FROM outbox_messages").get(0) : Int64),
      10L,
    )
  })
}
