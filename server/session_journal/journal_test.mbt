///|
async fn with_session(f : async (@database.DB, Int64) -> Unit) -> Unit {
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
    let sql =
      #|WITH channel AS (
      #|  INSERT INTO channels (alias, name) VALUES ('test', 'Test') RETURNING id
      #|)
      #|INSERT INTO agent_sessions (channel_id, alias, role)
      #|SELECT id, 'router', 'servant' FROM channel RETURNING id
    f(db, db.query_one(sql).get(0))
  })
}

///|
async test "Pi entries and CodeMode state survive reopening in append order" {
  with_session((db, id) => {
    let journal : &@agent_session.SessionJournal = @session_journal.PostgresSessionJournal::open(
      db, id,
    )
    assert_true(journal.get_entries().is_empty())
    let first = journal.generate_id()
    let batch = journal.append([
      {
        id: first,
        content: Message(User({ content: [Text("hello")], timestamp: 1, })),
      },
      {
        id: "z",
        content: Custom(
          custom_type="codemode-store",
          data=Some({ "set": { "key": "value" }, "delete": [] }),
        ),
      },
      { id: "a", content: ContextEdit(target_id=first), },
    ])
    assert_eq(batch[0].parent_id, None)
    assert_eq(batch[1].parent_id, Some(first))
    assert_eq(batch[2].parent_id, Some("z"))
    let reopened = @session_journal.PostgresSessionJournal::open(db, id)
    assert_eq(reopened.get_entries().length(), batch.length())
    for i, entry in reopened.get_entries() {
      assert_eq(entry.to_json(), batch[i].to_json())
    }
    let next = reopened.append([
      {
        id: reopened.generate_id(),
        content: Metadata({ "type": "session_info", "name": "router" }),
      },
    ])
    assert_eq(next[0].parent_id, Some("a"))
  })
}

///|
async test "a stale writer cannot fork the journal and duplicate IDs roll back the whole batch" {
  with_session((db, id) => {
    let writer = @session_journal.PostgresSessionJournal::open(db, id)
    let stale = @session_journal.PostgresSessionJournal::open(db, id)
    let content : @agent_session.SessionEntryContent = Custom(
      custom_type="test",
      data=None,
    )
    ignore(writer.append([{ id: "first", content, }]))
    try stale.append([{ id: "fork", content, }]) catch {
      Failure(_) => ()
      err => raise err
    } noraise {
      _ => fail("stale append succeeded")
    }
    assert_true(stale.get_entries().is_empty())
    try
      writer.append([{ id: "second", content, }, { id: "first", content, }])
    catch {
      _ => ()
    } noraise {
      _ => fail("duplicate append succeeded")
    }
    assert_eq(writer.get_entries().length(), 1)
    let reopened = @session_journal.PostgresSessionJournal::open(db, id)
    assert_eq(reopened.get_entries().length(), 1)
    assert_eq(reopened.get_entries()[0].id, "first")
  })
}
