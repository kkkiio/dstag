///|
async test "migrate initializes bookkeeping and is idempotent" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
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
    assert_eq(records, 4L)
    let applied : Int64 = db
      .query_one("SELECT count(*) FROM dschat_migrations")
      .get(0)
    assert_eq(applied, 4L)
  })
}

///|
async test "task queue migration routes legacy work by assignment worker name" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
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
      @fs.read_file("../migrations/dschat/v0001_init/up.sql").text(),
    )
    db.batch_execute(
      @fs.read_file("../migrations/dschat/v0002_reaction_actors/up.sql").text(),
    )
    db.batch_execute(
      (
        #|SET session_replication_role = replica;
        #|INSERT INTO tickets(id,channel_id,decision_id,mandate_id,origin_thread_id,alias,title) OVERRIDING SYSTEM VALUE
        #|VALUES(101,1,1,1,1,'ticket-a','A'),(102,1,2,2,1,'ticket-b','B');
        #|INSERT INTO assignments(id,ticket_id,alias,state,worker_name) OVERRIDING SYSTEM VALUE
        #|VALUES(201,101,'assignment-a','pending','server_agent'),(202,102,'assignment-b','running','devin');
        #|SET session_replication_role = origin;
        #|INSERT INTO dschat_tasks(id,task_name,status,args,run_after,enqueued_at,attempts,max_attempts,errors,worker_ids)
        #|VALUES('chat', 'dschat.message_created','ready','{}'::jsonb,NULL,1000,0,8,'[]'::jsonb,'[]'::jsonb);
        #|INSERT INTO router_tasks(id,task_name,status,args,run_after,enqueued_at,attempts,max_attempts,errors,worker_ids)
        #|VALUES('router', 'router.evaluate','ready','1'::jsonb,NULL,2000,0,8,'[]'::jsonb,'[]'::jsonb);
        #|INSERT INTO worker_tasks(id,task_name,status,args,run_after,enqueued_at,attempts,max_attempts,errors,worker_ids)
        #|VALUES('worker-a', 'worker.dispatch','ready','101'::jsonb,NULL,3000,0,8,'[]'::jsonb,'[]'::jsonb),
        #|('worker-b', 'worker.dispatch','running','102'::jsonb,NULL,4000,1,8,'[]'::jsonb,'[]'::jsonb),
        #|('worker-orphan', 'worker.dispatch','running','999'::jsonb,NULL,5000,1,8,'[]'::jsonb,'[]'::jsonb);
      ),
    )
    db.batch_execute(
      @fs.read_file("../migrations/dschat/v0003_task_queues/up.sql").text(),
    )
    let rows = db
      .query_all(
        "SELECT id,queue_name,run_after,lease_expires_at FROM dschat_tasks ORDER BY id",
      )
      .map(row => {
        (
          (row.get(0) : String),
          (row.get(1) : String),
          (row.get(2) : Int64),
          (row.get(3) : Int64?),
        )
      })
    assert_eq(rows, [
      ("chat", "chat", 1000L, None),
      ("router", "router", 2000L, None),
      ("worker-a", "worker:server_agent", 3000L, None),
      ("worker-b", "worker:devin", 4000L, Some(0L)),
      ("worker-orphan", "worker", 5000L, Some(0L)),
    ])
    let legacy : Int64 = db
      .query_one(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN ('router_tasks','worker_tasks')",
      )
      .get(0)
    assert_eq(legacy, 0L)
    let indexes : Int64 = db
      .query_one(
        "SELECT count(*) FROM pg_indexes WHERE schemaname=current_schema() AND indexname IN ('dschat_tasks_ready_idx','dschat_tasks_lease_idx')",
      )
      .get(0)
    assert_eq(indexes, 2L)
  })
}

///|
async test "attachment migration creates image storage tables and relaxes message content" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
  defer @async.protect_from_cancel(() => container.cleanup())
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(
      container.connection_string(ssl_mode="disable"),
    )
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    @application.migrate(db)
    let tables : Int64 = db
      .query_one(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN ('file_objects','dschat_attachments')",
      )
      .get(0)
    assert_eq(tables, 2L)
    let indexes : Int64 = db
      .query_one(
        "SELECT count(*) FROM pg_indexes WHERE schemaname=current_schema() AND indexname IN ('dschat_attachments_message_idx','dschat_attachments_channel_created_idx')",
      )
      .get(0)
    assert_eq(indexes, 2L)
    let constraint_def : String = db
      .query_one(
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='dschat_messages_content_check'",
      )
      .get(0)
    assert_true(constraint_def.contains("16000"))
    ignore(
      db.execute(
        "INSERT INTO \"user\"(id,name,email,\"emailVerified\") VALUES('u','User','u@example.test',true)",
      ),
    )
    let channel : Int64 = db
      .query_one(
        "INSERT INTO channels(alias,name) VALUES('team','Team') RETURNING id",
      )
      .get(0)
    let message : Int64 = db
      .query_one(
        "INSERT INTO dschat_messages(channel_id,author_type,content) VALUES($1,'agent','') RETURNING id",
        params=[channel],
      )
      .get(0)
    assert_true(message > 0L)
    try
      ignore(
        db.execute(
          "INSERT INTO dschat_messages(channel_id,author_type,content) VALUES($1,'agent',repeat('x',16001))",
          params=[channel],
        ),
      )
    catch {
      _ => ()
    } noraise {
      _ => fail("oversized message content accepted")
    }
    ignore(
      db.execute(
        "INSERT INTO file_objects(key,hash,size,content_type) VALUES('attachments/one','hash',4,'image/png')",
      ),
    )
    let sql =
      #|INSERT INTO dschat_attachments(id,channel_id,uploader_id,message_id,file_key,name,content_type,size)
      #|VALUES($1,$2,'u',$3,$4,'photo.png',$5,$6)
    ignore(
      db.execute(sql, params=[
        "a1", channel, message, "attachments/one", "image/png", 4L,
      ]),
    )
    try
      ignore(
        db.execute(sql, params=[
          "a2", channel, message, "attachments/two", "image/svg+xml", 4L,
        ]),
      )
    catch {
      _ => ()
    } noraise {
      _ => fail("unsupported MIME type accepted")
    }
    try
      ignore(
        db.execute(sql, params=[
          "a3", channel, message, "attachments/three", "image/png", 10_485_761L,
        ]),
      )
    catch {
      _ => ()
    } noraise {
      _ => fail("oversized attachment accepted")
    }
    try
      ignore(
        db.execute(sql, params=[
          "a4", channel, message, "attachments/four", "image/png", 0L,
        ]),
      )
    catch {
      _ => ()
    } noraise {
      _ => fail("empty attachment accepted")
    }
  })
}

///|
async test "memory log migration rebuilds the raw log table from the legacy shape" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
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
    let legacy : Array[String] = db
      .query_all(
        "SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='memory_raw_logs' ORDER BY ordinal_position",
      )
      .map(row => row.get(0))
    assert_eq(legacy, ["id", "session_id", "role", "content", "created_at"])
    @application.migrate(db)
    let columns : Array[String] = db
      .query_all(
        "SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='memory_raw_logs' ORDER BY ordinal_position",
      )
      .map(row => row.get(0))
    assert_eq(columns, [
      "id", "channel_id", "session_key", "role", "content", "content_hash", "created_at",
    ])
    let indexes : Array[String] = db
      .query_all(
        "SELECT indexname FROM pg_indexes WHERE schemaname=current_schema() AND tablename='memory_raw_logs' ORDER BY indexname",
      )
      .map(row => row.get(0))
    assert_eq(indexes, [
      "memory_raw_logs_channel_idx", "memory_raw_logs_dedup_idx", "memory_raw_logs_pkey",
      "memory_raw_logs_search_idx", "memory_raw_logs_session_idx",
    ])
    let applied : Int64 = db
      .query_one(
        "SELECT count(*) FROM dstag_migrations WHERE name IN ('v0001_init','v0002_memory_raw_logs')",
      )
      .get(0)
    assert_eq(applied, 2L)
    @application.migrate(db)
  })
}
