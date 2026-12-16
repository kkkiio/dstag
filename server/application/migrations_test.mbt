///|
async test "migrate initializes bookkeeping and is idempotent" {
  let container = @postgres.run(image="postgres:16-alpine")
  defer @async.protect_from_cancel(() => container.cleanup())
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(
      container.connection_string(ssl_mode="disable"),
    )
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    @application.migrate(db)
    let core : Int64 = db
      .query_one(
        "SELECT count(*) FROM dstag_migrations WHERE name='v0001_init'",
      )
      .get(0)
    assert_eq(core, 1L)
    let chat : Int64 = db
      .query_one(
        "SELECT count(*) FROM dschat_migrations WHERE name='v0001_init'",
      )
      .get(0)
    assert_eq(chat, 1L)
    let tables : Int64 = db
      .query_one(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN ('channels','dschat_messages','dstag_migrations','dschat_migrations')",
      )
      .get(0)
    assert_eq(tables, 4L)
    let foreign_key : Int64 = db
      .query_one(
        "SELECT count(*) FROM pg_constraint WHERE conname='triggers_assignment_fk'",
      )
      .get(0)
    assert_eq(foreign_key, 1L)
    @application.migrate(db)
    let records : Int64 = db
      .query_one("SELECT count(*) FROM dschat_migration_records")
      .get(0)
    assert_eq(records, 1L)
  })
}

///|
async test "migrate baselines an existing database" {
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
    @application.migrate(db)
    let tables : Int64 = db
      .query_one(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN ('channels','dschat_messages')",
      )
      .get(0)
    assert_eq(tables, 2L)
    let applied : Int64 = db
      .query_one("SELECT count(*) FROM dschat_migrations")
      .get(0)
    assert_eq(applied, 2L)
  })
}
