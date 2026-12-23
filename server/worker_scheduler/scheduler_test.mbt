///|
priv struct EchoAgent {}

///|
impl @worker_scheduler.Agent for EchoAgent with fn run(_, turn) {
  "Done: " + turn.title
}

///|
async fn with_db(f : async (@database.DB) -> Unit) -> Unit {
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
    f(db)
  })
}

///|
async test "worker executes a Ticket and reports a worker_response Event" {
  with_db(db => {
    let channel : Int64 = db
      .query_one(
        "INSERT INTO channels(alias,name) VALUES('test','Test') RETURNING id",
      )
      .get(0)
    let source : Int64 = db
      .query_one(
        "INSERT INTO sources(channel_id,alias,type,name) VALUES($1,'source','test','Test') RETURNING id",
        params=[channel],
      )
      .get(0)
    let thread : Int64 = db
      .query_one(
        "INSERT INTO threads(source_id,alias,external_key) VALUES($1,'thread-1','t') RETURNING id",
        params=[source],
      )
      .get(0)
    let event : Int64 = db
      .query_one(
        (
          #|INSERT INTO events(channel_id,thread_id,kind,source_id,alias,is_human,addressed,occurred_at,content_snapshot)
          #|VALUES($1,$2,'source_event',$3,'event-1',true,'mention',now(),'@ds fix redirect') RETURNING id
        ),
        params=[channel, thread, source],
      )
      .get(0)
    ignore(
      db.execute(
        "INSERT INTO channel_worker_grants(channel_id,worker_name,snapshot) VALUES($1,'worker','{}'::jsonb)",
        params=[channel],
      ),
    )
    let ticket : Int64 = db
      .query_one(
        (
          #|INSERT INTO tickets(channel_id,origin_event_id,alias,title,brief)
          #|VALUES($1,$2,'ticket-1','Fix redirect','Fix the login redirect') RETURNING id
        ),
        params=[channel, event],
      )
      .get(0)
    ignore(
      db.execute(
        "INSERT INTO assignments(ticket_id,alias,worker_name) VALUES($1,'assignment-1','worker')",
        params=[ticket],
      ),
    )
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    db.with_transaction(tx => {
      ignore(
        @jobs.dispatch.enqueue(
          queue,
          tx,
          args=ticket,
          queue_name=@jobs.worker_queue("worker"),
        ),
      )
    })
    let worker = @tasks.Worker::new(
      store=queue,
      queue_name=@jobs.worker_queue("worker"),
      tasks=[
        @worker_scheduler.handler(db, queues, { "worker": EchoAgent::{ } }),
      ],
    )
    assert_true(@async.with_timeout(10000, () => worker.run_once()))
    let row = db.query_one(
      "SELECT state,ended_reason,delivered_at IS NOT NULL FROM assignments WHERE ticket_id=$1",
      params=[ticket],
    )
    assert_eq((row.get(0) : String), "ended")
    assert_eq((row.get(1) : String?), Some("completed"))
    assert_true(row.get(2))
    let report = db.query_one(
      "SELECT kind,assignment_id,request_event_id,thread_id,content_snapshot FROM events WHERE assignment_id IS NOT NULL",
    )
    assert_eq((report.get(0) : String), "worker_response")
    assert_eq((report.get(1) : Int64), 1L)
    assert_eq((report.get(2) : Int64), event)
    assert_eq((report.get(3) : Int64), thread)
    assert_eq((report.get(4) : String), "Done: Fix redirect")
    let queued : Int64 = db
      .query_one(
        "SELECT count(*) FROM dschat_tasks WHERE task_name=$1 AND status='ready'",
        params=[@jobs.evaluate.name],
      )
      .get(0)
    assert_eq(queued, 1L)
  })
}
