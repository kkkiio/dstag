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
      @source.handler(db),
    ])
    let llm = @faux.FauxLLM()
    let progress = @agent_reaction.sink()
    let message = @chat.post(db, queue, "a", channel, "@ds status?")
    assert_true(ingest.run_once())
    @servant.consume_channel(db, queues, llm, channel, progress=Some(progress))
    for _ in 0..<2 {
      ignore(
        db.execute(
          "UPDATE servant_consumers SET next_attempt_at=now()-interval '1 second' WHERE channel_id=$1",
          params=[channel],
        ),
      )
      @servant.consume_channel(
        db,
        queues,
        llm,
        channel,
        progress=Some(progress),
      )
    }
    let attempts = db
      .query_all(
        "SELECT attempt,status,error FROM servant_attempts WHERE channel_id=$1 ORDER BY id",
        params=[channel],
      )
      .map(row => {
        (
          (row.get(0) : Int32),
          (row.get(1) : String),
          (row.get(2) : String?).unwrap_or(""),
        )
      })
    assert_eq(attempts.map(entry => (entry.0, entry.1)), [
      (1, "failed"),
      (2, "failed"),
      (3, "skipped"),
    ])
    assert_true(attempts[2].2.contains("Servant did not finish normally"))
    let event_id : Int64 = db
      .query_one(
        "SELECT id FROM events WHERE channel_id=$1 AND content_snapshot='@ds status?'",
        params=[channel],
      )
      .get(0)
    let offset : Int64 = db
      .query_one(
        "SELECT last_event_id FROM servant_consumers WHERE channel_id=$1",
        params=[channel],
      )
      .get(0)
    assert_eq(offset, event_id)
    let queued : Int64 = db
      .query_one(
        "SELECT count(*) FROM dschat_tasks WHERE task_name='servant.evaluate'",
      )
      .get(0)
    assert_eq(queued, 0L)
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
