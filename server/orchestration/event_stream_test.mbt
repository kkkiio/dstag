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
    assert_eq(@orchestration.due_channels(db), [channel])
    let batch = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(batch.events.length(), 1)
    assert_eq(batch.events[0].id, first.event_id)
    assert_eq(batch.max_event_id, first.event_id)
    assert_true(@orchestration.finish_batch(db, servant, batch))
    assert_true(@orchestration.begin_batch(db, servant) is None)
    assert_true(@orchestration.due_channels(db).is_empty())
  })
}

///|
async test "channel cursor batches contiguous Thread events" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let thread_a = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-a",
      event_key="a1",
      content="@ds a1",
      is_human=true,
      addressed=Some(Mention),
    )
    let a2 = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-a",
      event_key="a2",
      content="a2",
      is_human=true,
    )
    let thread_b = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-b",
      event_key="b1",
      content="@ds b1",
      is_human=true,
      addressed=Some(Mention),
    )
    let a3 = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-a",
      event_key="a3",
      content="a3",
      is_human=true,
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let first = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(first.thread_id, thread_a.thread_id)
    assert_eq(first.events.map(event => event.id), [
      thread_a.event_id,
      a2.event_id,
    ])
    assert_eq(first.max_event_id, a2.event_id)
    assert_true(@orchestration.finish_batch(db, servant, first))
    let second = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(second.thread_id, thread_b.thread_id)
    assert_eq(second.events.map(event => event.id), [thread_b.event_id])
    assert_true(@orchestration.finish_batch(db, servant, second))
    let third = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(third.thread_id, thread_a.thread_id)
    assert_eq(third.events.map(event => event.id), [a3.event_id])
    assert_true(@orchestration.finish_batch(db, servant, third))
  })
}

///|
async test "trigger rules skip chatter and muted Events while advancing the cursor" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let chatter = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="chatter before mention",
      is_human=true,
    )
    let servant = @orchestration.ensure_servant(db, channel)
    assert_true(@orchestration.begin_batch(db, servant) is None)
    let cursor : Int64 = db
      .query_one(
        "SELECT last_event_id FROM servant_consumers WHERE channel_id=$1",
        params=[channel],
      )
      .get(0)
    assert_eq(cursor, chatter.event_id)
    let explicit = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-2",
      content="@ds start",
      is_human=true,
      addressed=Some(Mention),
    )
    let first = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(first.events.map(event => event.id), [explicit.event_id])
    assert_true(@orchestration.finish_batch(db, servant, first))
    ignore(
      db.execute(
        "UPDATE threads SET muted_until=now()+interval '1 hour' WHERE id=$1",
        params=[explicit.thread_id],
      ),
    )
    let muted = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-3",
      content="chatter while muted",
      is_human=true,
    )
    assert_true(@orchestration.begin_batch(db, servant) is None)
    let cursor : Int64 = db
      .query_one(
        "SELECT last_event_id FROM servant_consumers WHERE channel_id=$1",
        params=[channel],
      )
      .get(0)
    assert_eq(cursor, muted.event_id)
    let explicit2 = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-4",
      content="@ds wake up",
      is_human=true,
      addressed=Some(Mention),
    )
    assert_true(
      (
        db
        .query_one("SELECT muted_until IS NULL FROM threads WHERE id=$1", params=[
          explicit.thread_id,
        ])
        .get(0) : Bool),
    )
    let batch = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(batch.events.map(event => event.id), [explicit2.event_id])
    assert_true(@orchestration.finish_batch(db, servant, batch))
    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-5",
      content="follow-up after mention",
      is_human=true,
    )
    let after = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(after.events.map(event => event.id), [follow.event_id])
    assert_true(@orchestration.finish_batch(db, servant, after))
  })
}

///|
async test "muted human Events are excluded from batches while the cursor advances" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let first = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds start",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let initial = @orchestration.begin_batch(db, servant).unwrap()
    assert_true(@orchestration.finish_batch(db, servant, initial))
    ignore(
      db.execute(
        "UPDATE threads SET muted_until=now()+interval '1 hour' WHERE id=$1",
        params=[first.thread_id],
      ),
    )
    let trigger : Int64 = db
      .query_one(
        (
          #|INSERT INTO events(channel_id,thread_id,kind,source_id,alias,is_human,addressed,occurred_at,content_snapshot)
          #|VALUES($1,$2,'source_event',$3,'event-2',true,'mention',now(),'@ds trigger') RETURNING id
        ),
        params=[channel, first.thread_id, source],
      )
      .get(0)
    let muted = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-3",
      content="muted chatter",
      is_human=true,
    )
    let batch = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(batch.events.map(event => event.id), [trigger])
    assert_eq(batch.max_event_id, muted.event_id)
    assert_true(@orchestration.finish_batch(db, servant, batch))
    let cursor : Int64 = db
      .query_one(
        "SELECT last_event_id FROM servant_consumers WHERE channel_id=$1",
        params=[channel],
      )
      .get(0)
    assert_eq(cursor, muted.event_id)
  })
}

///|
async test "retry loading excludes muted human Events from the stored batch" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let first = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds start",
      is_human=true,
      addressed=Some(Mention),
    )
    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-2",
      content="follow-up",
      is_human=true,
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(batch.events.map(event => event.id), [
      first.event_id,
      follow.event_id,
    ])
    assert_eq(
      @orchestration.fail_batch(db, servant, batch, "boom"),
      @orchestration.Retry,
    )
    ignore(
      db.execute(
        "UPDATE threads SET muted_until=now()+interval '1 hour' WHERE id=$1",
        params=[first.thread_id],
      ),
    )
    ignore(
      db.execute(
        "UPDATE servant_consumers SET next_attempt_at=now()-interval '1 second' WHERE channel_id=$1",
        params=[channel],
      ),
    )
    let retry = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(retry.events.map(event => event.id), [first.event_id])
    assert_eq(retry.max_event_id, follow.event_id)
    assert_true(@orchestration.finish_batch(db, servant, retry))
  })
}

///|
async test "failed batches retry three times and then skip without blocking the Channel" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let first = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds first",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(batch.attempt, 1)
    assert_eq(
      @orchestration.fail_batch(db, servant, batch, "boom"),
      @orchestration.Retry,
    )
    assert_true(@orchestration.begin_batch(db, servant) is None)
    ignore(
      db.execute(
        "UPDATE servant_consumers SET next_attempt_at=now()-interval '1 second' WHERE channel_id=$1",
        params=[channel],
      ),
    )
    let second = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(second.attempt, 2)
    assert_eq(second.events.map(event => event.id), [first.event_id])
    assert_eq(
      @orchestration.fail_batch(db, servant, second, "boom-2"),
      @orchestration.Retry,
    )
    ignore(
      db.execute(
        "UPDATE servant_consumers SET next_attempt_at=now()-interval '1 second' WHERE channel_id=$1",
        params=[channel],
      ),
    )
    let third = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(third.attempt, 3)
    assert_eq(
      @orchestration.fail_batch(db, servant, third, "boom-3"),
      @orchestration.Skipped,
    )
    let attempts = db
      .query_all(
        "SELECT attempt,status,error FROM servant_attempts WHERE channel_id=$1 ORDER BY id",
        params=[channel],
      )
      .map(row => {
        ((row.get(0) : Int32), (row.get(1) : String), (row.get(2) : String))
      })
    assert_eq(attempts, [
      (1, "failed", "boom"),
      (2, "failed", "boom-2"),
      (3, "skipped", "boom-3"),
    ])
    let row = db.query_one(
      "SELECT last_event_id,batch_last_event_id FROM servant_consumers WHERE channel_id=$1",
      params=[channel],
    )
    assert_eq(
      ((row.get(0) : Int64), (row.get(1) : Int64?)),
      (first.event_id, None),
    )
    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-2",
      event_key="event-2",
      content="@ds second",
      is_human=true,
      addressed=Some(Mention),
    )
    let next = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(next.events.map(event => event.id), [follow.event_id])
    assert_true(@orchestration.finish_batch(db, servant, next))
  })
}

///|
async test "interrupted running attempts consume an attempt and recover" {
  with_db(db => {
    let (channel, source) = setup_source(db)
    let first = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="thread-1",
      event_key="event-1",
      content="@ds first",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant).unwrap()
    assert_true(@orchestration.begin_batch(db, servant) is None)
    let attempt = db.query_one(
      "SELECT attempt,status,error FROM servant_attempts WHERE channel_id=$1 ORDER BY id LIMIT 1",
      params=[channel],
    )
    assert_eq(
      (
        (attempt.get(0) : Int32),
        (attempt.get(1) : String),
        (attempt.get(2) : String?),
      ),
      (1, "failed", Some("Servant consumer interrupted")),
    )
    ignore(
      db.execute(
        "UPDATE servant_consumers SET next_attempt_at=now()-interval '1 second' WHERE channel_id=$1",
        params=[channel],
      ),
    )
    let retry = @orchestration.begin_batch(db, servant).unwrap()
    assert_eq(retry.attempt, 2)
    assert_eq(retry.events.map(event => event.id), [first.event_id])
    assert_true(@orchestration.finish_batch(db, servant, retry))
    assert_eq(batch.attempt, 1)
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
    ignore(
      @orchestration.ingest(
        db,
        source_id=source,
        thread_key="thread-1",
        event_key="event-1",
        content="@ds fix redirect",
        is_human=true,
        addressed=Some(Mention),
      ),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant).unwrap()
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
    assert_true(@orchestration.finish_batch(db, servant, batch))
    assert_true(@orchestration.begin_batch(db, servant) is None)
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
    let batch = @orchestration.begin_batch(db, servant).unwrap()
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
    assert_true(@orchestration.finish_batch(db, servant, batch))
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
    let next = @orchestration.begin_batch(db, servant).unwrap()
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
    assert_true(@orchestration.finish_batch(db, servant, next))
  })
}
