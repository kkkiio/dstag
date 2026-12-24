///|
async test "a failed Servant turn acknowledges its batch and records a failed receipt" {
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
    db.batch_execute(
      (
        #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES('a','Alice','a@example.test',true)
      ),
    )
    let channel = @chat.create_channel(db, "a", "ops")
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let ingest = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @source.handler(db, queues=Some(queues)),
    ])
    let llm = @faux.FauxLLM()
    let progress = @agent_reaction.sink()
    let servant = @tasks.Worker::new(
      store=queue,
      queue_name=@jobs.servant_queue,
      tasks=[@servant.handler(db, queues, llm, progress=Some(progress))],
    )
    let message = @chat.post(db, queue, "a", channel, "@ds status?")
    assert_true(ingest.run_once())
    assert_true(servant.run_once())
    let task = db.query_one(
      "SELECT status,attempts,errors::text FROM dschat_tasks WHERE task_name=$1 ORDER BY started_at DESC LIMIT 1",
      params=[@jobs.evaluate.name],
    )
    assert_eq((task.get(0) : String), "failed")
    assert_eq((task.get(1) : Int32), 1)
    assert_true(
      (task.get(2) : String).contains("Servant did not finish normally"),
    )
    let event_id : Int64 = db
      .query_one(
        "SELECT id FROM events WHERE channel_id=$1 AND content_snapshot='@ds status?'",
        params=[channel],
      )
      .get(0)
    let offset : Int64 = db
      .query_one(
        "SELECT last_event_id FROM servant_offsets WHERE thread_id=(SELECT thread_id FROM events WHERE id=$1)",
        params=[event_id],
      )
      .get(0)
    assert_eq(offset, event_id)
    let state : String = db
      .query_one(
        "SELECT state FROM dschat_message_progress WHERE message_id=$1",
        params=[message],
      )
      .get(0)
    assert_eq(state, "failed")
    let failure : String = db
      .query_one(
        (
          #|SELECT emoji FROM dschat_message_reactions
          #|WHERE message_id=$1 AND actor_type='agent'
        ),
        params=[message],
      )
      .get(0)
    assert_eq(failure, "❌")
  })
}
