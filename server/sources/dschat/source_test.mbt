///|
async test "Chat snapshots cross the queue once and create Tickets and replies" {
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
      #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES
      #|('a','Alice','alice@example.test',true),('b','Bob','bob@example.test',true)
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
    let other = @chat.create_channel(db, "a", "other")
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let worker = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @dschat.handler(db),
    ])
    let missing = @pg_tasks.PostgresTaskBackend::new(
      db,
      table="unavailable_queue",
    )
    try @chat.post(db, missing, "a", channel, "cannot enqueue") catch {
      _ => ()
    } noraise {
      _ => fail("unavailable queue accepted work")
    }
    assert_true(@chat.messages(db, "a", channel).is_empty())
    let root = @chat.post(db, queue, "a", channel, "@ds fix the redirect")
    try
      @chat.post(db, queue, "a", other, "wrong thread", root=Some(root))
    catch {
      @channels.NotFound => ()
      e => raise e
    } noraise {
      _ => fail("cross-channel reply")
    }
    try @chat.messages(db, "b", channel) catch {
      @channels.NotFound => ()
      e => raise e
    } noraise {
      _ => fail("non-member saw Chat")
    }
    ignore(
      db.execute("UPDATE dschat_messages SET content='edited' WHERE id=$1", params=[
        root,
      ]),
    )
    assert_eq((db.query_one("SELECT count(*) FROM events").get(0) : Int64), 0L)
    assert_true(worker.run_once())
    ignore(
      db.execute(
        "UPDATE dschat_tasks SET status='ready' WHERE status='successful'",
      ),
    )
    assert_true(worker.run_once())
    let event = db.query_one("SELECT content_snapshot FROM events")
    assert_eq((event.get(0) : String), "@ds fix the redirect")
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant, 1).unwrap()
    let accepted = @orchestration.route(
      db,
      servant,
      thread_id=batch.thread_id,
      event_id=batch.events[0].id,
      @orchestration.CreateTicket(
        title="Redirect",
        brief=Some("@ds fix the redirect"),
        acknowledgement=Some("On it"),
      ),
    )
    @orchestration.finish_batch(
      db,
      servant,
      batch.thread_id,
      batch.max_event_id,
    )
    let ticket = accepted.ticket_id.unwrap()
    try @tickets.detail(db, other, ticket) catch {
      @channels.NotFound => ()
      e => raise e
    } noraise {
      _ => fail("ticket escaped its Channel")
    }
    @chat.add_member(db, "a", channel, "bob@example.test")
    assert_true(
      @tickets.list(db, channel)
      is [{ "title": "Redirect", "state": "pending", .. }],
    )
    assert_true(
      @tickets.detail(db, channel, ticket)
      is { "scope": "@ds fix the redirect", "assignments": [_], .. },
    )
    assert_true(@tickets.list(db, other).is_empty())
    @dschat.deliver(db)
    @dschat.deliver(db)
    assert_true(
      @chat.messages(db, "b", channel, root=Some(root))
      is [{ "kind": "agent", "content": "On it", .. }],
    )
    let identity = @channels.ServantName::parse("rc1")
    assert_true(
      @chat.messages(db, "b", channel, root=Some(root), identity~)
      is [{ "author": "rc1", .. }],
    )
    assert_false(worker.run_once())
    ignore(@chat.post(db, queue, "b", channel, "More context", root=Some(root)))
    assert_true(worker.run_once())
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM events WHERE is_human AND addressed IS NULL",
        )
        .get(0) : Int64),
      1L,
    )
    for
      text in [
        "Hello @RC1, please check", "Hello @rc12", "a@rc1.org", "@ds hello",
      ] {
      ignore(@chat.post(db, queue, "a", channel, text, identity~))
      assert_true(worker.run_once())
    }
    let addressed = db
      .query_all(
        "SELECT content_snapshot FROM events WHERE addressed='mention' ORDER BY id",
      )
      .map(row => (row.get(0) : String))
    assert_eq(addressed, ["@ds fix the redirect", "Hello @RC1, please check"])
  })
}
