///|
async fn run_job(
  worker : @tasks.Worker,
  db : @database.DB,
  table : String,
) -> Unit {
  assert_true(@async.with_timeout(10000, () => worker.run_once()))
  let row = db.query_one(
    "SELECT status,errors::text FROM \{table} ORDER BY enqueued_at DESC LIMIT 1",
  )
  assert_eq((row.get(0) : String), "successful", msg=(row.get(1) : String))
}

///|
async test "a Channel routes work, delivers reports and resumes the cloud session on follow-up" {
  let container = @postgres.run(image="postgres:16-alpine")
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
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let router = @pg_tasks.PostgresTaskBackend::new(db, table="router_tasks")
    let worker = @pg_tasks.PostgresTaskBackend::new(db, table="worker_tasks")
    let queues : @jobs.Queues = { router, worker, }
    let ingest = @tasks.Worker::new(store=queue, tasks=[
      @source.handler(db, queues=Some(queues)),
    ])
    let llm = @faux.FauxLLM()
    let accept =
      #|const context = await tools.orchestrator_read({})
      #|if (context.thread[0].text !== "@ds fix the redirect") throw Error("missing trigger")
      #|await tools.orchestrator_route({action:"accept",title:"Redirect",acknowledgement:"On it"})
    let stop =
      #|const context = await tools.orchestrator_read({})
      #|await tools.orchestrator_route({action:"stop",ticket_id:context.tickets[0].id,reason:"Stopped by Alice"})
    for code in [accept, stop, "await tools.orchestrator_reply({text:'Hello'})"] {
      llm.append_responses([
        @faux.faux_message(
          [@faux.faux_tool_call("codemode", { "code": code })],
          stop_reason=ToolUse,
        ),
        @faux.faux_message([@faux.faux_text("done")]),
      ])
    }
    let route = @tasks.Worker::new(store=router, tasks=[
      @router_agent.handler(db, queues, llm),
    ])
    let agent = @devin_cloud.DevinCloud::new(command="node", args=[
      "workers/devin_cloud/test_agent.mjs",
    ])
    let dispatch = @tasks.Worker::new(store=worker, tasks=[
      @worker_scheduler.handler(db, queues, agent),
    ])
    ignore(@chat.post(db, queue, "a", channel, "ordinary conversation"))
    run_job(ingest, db, "dschat_tasks")
    assert_false(route.run_once())
    let root = @chat.post(db, queue, "a", channel, "@ds fix the redirect")
    run_job(ingest, db, "dschat_tasks")
    run_job(route, db, "router_tasks")
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "On it", .. }],
    )
    run_job(dispatch, db, "worker_tasks")
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "Redirect checked", .. }, _],
    )
    ignore(
      @chat.post(db, queue, "a", channel, "Also check Safari", root=Some(root)),
    )
    run_job(ingest, db, "dschat_tasks")
    assert_false(route.run_once())
    run_job(dispatch, db, "worker_tasks")
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(root))
      is [{ "content": "Safari checked", .. }, _, _, _],
    )
    ignore(@chat.post(db, queue, "a", channel, "@ds stop the redirect work"))
    run_job(ingest, db, "dschat_tasks")
    run_job(route, db, "router_tasks")
    run_job(dispatch, db, "worker_tasks")
    assert_eq(
      (
        db
        .query_one("SELECT status FROM agent_sessions WHERE role='worker'")
        .get(0) : String),
      "ended",
    )
    let question = @chat.post(db, queue, "a", channel, "@ds hello")
    run_job(ingest, db, "dschat_tasks")
    run_job(route, db, "router_tasks")
    @source.deliver(db)
    assert_true(
      @chat.messages(db, "a", channel, root=Some(question))
      is [{ "content": "Hello", .. }],
    )
    assert_eq((db.query_one("SELECT count(*) FROM tickets").get(0) : Int64), 1)
  })
}
