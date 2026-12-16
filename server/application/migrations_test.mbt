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
    let thread_evals : Int64 = db
      .query_one(
        "SELECT count(*) FROM dstag_migrations WHERE name='v0003_thread_evals'",
      )
      .get(0)
    assert_eq(thread_evals, 1L)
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

///|
async test "migrate upgrades a legacy database to thread-scoped evals" {
  let container = @postgres.run(image="postgres:16-alpine")
  defer @async.protect_from_cancel(() => container.cleanup())
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(
      container.connection_string(ssl_mode="disable"),
    )
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    db.batch_execute(
      @fs.read_file("../migrations/dstag/v0001_init/up.sql").text(),
    )
    db.batch_execute(
      (
        #|ALTER TABLE assignments RENAME COLUMN worker_name TO worker_id;
        #|ALTER TABLE assignments DROP COLUMN worker_snapshot;
        #|ALTER TABLE channel_worker_grants RENAME COLUMN worker_name TO worker_id;
        #|INSERT INTO channels(alias,name) VALUES('c','C');
        #|INSERT INTO agent_sessions(channel_id,alias,role) VALUES(1,'router','router');
        #|INSERT INTO sources(channel_id,alias,type,name) VALUES(1,'s','dschat','Chat');
        #|INSERT INTO threads(source_id,alias,external_key) VALUES(1,'t','root');
        #|INSERT INTO triggers(channel_id,kind,source_id,alias,is_human,addressed,occurred_at,content_snapshot,available_at)
        #|VALUES(1,'source_event',1,'tr',true,'mention',now(),'hi',now());
        #|INSERT INTO trigger_threads(trigger_id,thread_id,is_primary) VALUES(1,1,true);
        #|INSERT INTO evals(channel_id,router_session_id,policy_version) VALUES(1,1,'v1');
        #|INSERT INTO eval_triggers(eval_id,trigger_id) VALUES(1,1);
      ),
    )
    @application.migrate(db)
    assert_eq(
      (db.query_one("SELECT thread_id FROM evals WHERE id=1").get(0) : Int64),
      1L,
    )
    assert_eq(
      (db.query_one("SELECT status FROM evals WHERE id=1").get(0) : String),
      "cancelled",
    )
    assert_true(
      (
        db
        .query_one(
          "SELECT requeued_at IS NOT NULL FROM eval_triggers WHERE eval_id=1",
        )
        .get(0) : Bool),
    )
    assert_eq(
      (db.query_one("SELECT count(*) FROM dstag_migrations").get(0) : Int64),
      3L,
    )
    assert_true(
      (
        db
        .query_one(
          "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='assignments' AND column_name='worker_name') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='assignments' AND column_name='worker_snapshot')",
        )
        .get(0) : Bool),
    )
  })
}
