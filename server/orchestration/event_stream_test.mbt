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
async fn setup_source(db : @database.DB) -> (Int64, Int64) {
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
  (channel, source)
}

///|
async test "event ingestion is idempotent and offsets consume batches linearly" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let first = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds fix redirect",
      is_human=true,
      addressed=Some(Mention),
    )
    assert_false(first.duplicate)
    let duplicate = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds fix redirect",
      is_human=true,
      addressed=Some(Mention),
    )
    assert_true(duplicate.duplicate)
    assert_eq(duplicate.event_id, first.event_id)
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant, first.thread_id).unwrap()
    assert_eq(batch.events.length(), 1)
    assert_eq(batch.events[0].id, first.event_id)
    assert_eq(batch.max_event_id, first.event_id)
    @orchestration.finish_batch(db, servant, first.thread_id)
    assert_true(
      @orchestration.begin_batch(db, servant, first.thread_id) is None,
    )
  })
}

///|
async test "acknowledged batch is not replayed after a failed turn" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let first = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds fix redirect",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant, first.thread_id).unwrap()
    assert_eq(batch.events.length(), 1)
    assert_true(
      @orchestration.begin_batch(db, servant, first.thread_id) is None,
    )
    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-2",
      content="follow-up",
      is_human=true,
    )
    let next = @orchestration.begin_batch(db, servant, first.thread_id).unwrap()
    assert_eq(next.events.length(), 1)
    assert_eq(next.events[0].id, follow.event_id)
    @orchestration.finish_batch(db, servant, next.thread_id)
  })
}

///|
async test "route creates one Ticket and one reply on replay" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    ignore(
      db.execute(
        "INSERT INTO channel_worker_grants(channel_id,worker_name,snapshot) VALUES($1,'worker','{\"environment\":\"local\"}'::jsonb)",
        params=[channel],
      ),
    )
    let result = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds fix redirect",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant, result.thread_id).unwrap()
    let event = batch.events[0]
    let first = @orchestration.route(
      db,
      servant,
      thread_id=batch.thread_id,
      event_id=event.id,
      @orchestration.CreateTicket(
        title="Fix redirect",
        brief=Some("Fix the login redirect"),
        acknowledgement=Some("On it"),
      ),
      worker_name=Some("worker"),
    )
    let replay = @orchestration.route(
      db,
      servant,
      thread_id=batch.thread_id,
      event_id=event.id,
      @orchestration.CreateTicket(
        title="Fix redirect",
        brief=Some("Fix the login redirect"),
        acknowledgement=Some("On it"),
      ),
    )
    assert_true(first.ticket_id is Some(_))
    assert_eq(replay.ticket_id, first.ticket_id)
    assert_eq((db.query_one("SELECT count(*) FROM tickets").get(0) : Int64), 1L)
    assert_eq(
      (db.query_one("SELECT count(*) FROM assignments").get(0) : Int64),
      1L,
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM outbox_messages WHERE kind='acknowledgement'",
        )
        .get(0) : Int64),
      1L,
    )
    @orchestration.finish_batch(db, servant, batch.thread_id)
    assert_true(
      @orchestration.begin_batch(db, servant, batch.thread_id) is None,
    )
  })
}

///|
async test "muted unaddressed Events advance the offset without entering a batch" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let result = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds start",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    ignore(@orchestration.begin_batch(db, servant, result.thread_id))
    @orchestration.finish_batch(db, servant, result.thread_id)
    ignore(
      db.execute(
        "UPDATE threads SET muted_until=now()+interval '1 hour' WHERE id=$1",
        params=[result.thread_id],
      ),
    )
    let muted = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-2",
      content="chatter while muted",
      is_human=true,
    )
    assert_true(
      @orchestration.begin_batch(db, servant, result.thread_id) is None,
    )
    let offset : Int64 = db
      .query_one(
        "SELECT last_event_id FROM servant_offsets WHERE thread_id=$1",
        params=[result.thread_id],
      )
      .get(0)
    assert_eq(offset, muted.event_id)
    let explicit = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-3",
      content="@ds wake up",
      is_human=true,
      addressed=Some(Mention),
    )
    assert_true(
      (
        db
        .query_one("SELECT muted_until IS NULL FROM threads WHERE id=$1", params=[
          result.thread_id,
        ])
        .get(0) : Bool),
    )
    let batch = @orchestration.begin_batch(db, servant, result.thread_id).unwrap()
    assert_eq(batch.events.length(), 1)
    assert_eq(batch.events[0].id, explicit.event_id)
    @orchestration.finish_batch(db, servant, result.thread_id)
    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-4",
      content="follow-up after mention",
      is_human=true,
    )
    let after = @orchestration.begin_batch(db, servant, result.thread_id).unwrap()
    assert_eq(after.events[0].id, follow.event_id)
  })
}

///|
async test "attach_event links a follow-up Event and starts a new Assignment" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    ignore(
      db.execute(
        "INSERT INTO channel_worker_grants(channel_id,worker_name,snapshot) VALUES($1,'worker','{}'::jsonb)",
        params=[channel],
      ),
    )
    let first = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds fix redirect",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant, first.thread_id).unwrap()
    let created = @orchestration.route(
      db,
      servant,
      thread_id=batch.thread_id,
      event_id=first.event_id,
      @orchestration.CreateTicket(
        title="Fix redirect",
        brief=Some("Fix the login redirect"),
        acknowledgement=None,
      ),
    )
    @orchestration.finish_batch(db, servant, batch.thread_id)
    let ticket = created.ticket_id.unwrap()
    ignore(
      db.execute(
        "UPDATE assignments SET state='ended',ended_at=now(),ended_reason='completed' WHERE ticket_id=$1",
        params=[ticket],
      ),
    )
    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-2",
      content="@ds also check Safari",
      is_human=true,
      actor=Some("alice"),
    )
    let next = @orchestration.begin_batch(db, servant, first.thread_id).unwrap()
    assert_eq(next.events[0].id, follow.event_id)
    let attached = @orchestration.route(
      db,
      servant,
      thread_id=next.thread_id,
      event_id=follow.event_id,
      @orchestration.Attach(ticket_id=ticket),
      queues=None,
    )
    assert_eq(attached.ticket_id, Some(ticket))
    assert_true(attached.assignment_id is Some(_))
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM ticket_events WHERE ticket_id=$1 AND event_id=$2 AND processed_by_assignment_id IS NULL",
          params=[ticket, follow.event_id],
        )
        .get(0) : Int64),
      1L,
    )
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM assignments WHERE ticket_id=$1", params=[
          ticket,
        ])
        .get(0) : Int64),
      2L,
    )
    @orchestration.finish_batch(db, servant, next.thread_id)
  })
}
