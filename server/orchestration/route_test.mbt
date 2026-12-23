///|
async fn with_channel(
  run : async (@database.DB, @orchestration.Router, Int64) -> Unit,
) -> Unit {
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
    let channel_id = @channels.create_channel(
      db,
      channel_alias="team",
      name="Team",
    )
    ignore(
      db.execute(
        "INSERT INTO channel_worker_grants(channel_id,worker_name,description) VALUES($1,'worker','Hosted repository work')",
        params=[channel_id],
      ),
    )
    let source_id = @channels.create_source(
      db,
      channel_id~,
      source_alias="chat",
      name="Chat",
      kind="dschat",
    )
    run(db, @orchestration.ensure_router(db, channel_id), source_id)
  })
}

///|
async fn request_in_thread(
  db : @database.DB,
  source_id : Int64,
  thread_key : String,
  key : String,
) -> @orchestration.IntakeResult {
  @orchestration.ingest(
    db,
    source_id~,
    thread_key~,
    event_key=key,
    content="Please fix this",
    actor=Some("user"),
    is_human=true,
    addressed=Some(Mention),
  )
}

///|
async fn request(
  db : @database.DB,
  source_id : Int64,
  key : String,
) -> @orchestration.IntakeResult {
  request_in_thread(db, source_id, key, key)
}

///|
async fn batch(
  db : @database.DB,
  router : @orchestration.Router,
) -> @orchestration.Eval {
  @orchestration.begin_eval(db, router, policy_version="v1").unwrap()
}

///|
async fn ordinary(
  db : @database.DB,
  source : Int64,
  key : String,
) -> @orchestration.IntakeResult {
  @orchestration.ingest(
    db,
    source_id=source,
    thread_key="one",
    event_key=key,
    content=key,
    is_human=true,
  )
}

///|
async test "a frozen Channel batch preserves authority and committed actions across retries" {
  with_channel((db, router, source) => {
    let a = request_in_thread(db, source, "one", "one")
    let b = request_in_thread(db, source, "one", "two")
    let c = request_in_thread(db, source, "one", "three")
    let eval = batch(db, router)
    assert_eq(eval.triggers.length(), 3)
    let late = request_in_thread(db, source, "one", "four")
    let accepted = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=a.trigger_id,
      Accept(title="Fix", acknowledgement=Some("On it")),
    )
    let again = batch(db, router)
    assert_eq(again.id, eval.id)
    assert_eq(again.triggers.map(t => t.id), [b.trigger_id, c.trigger_id])
    let query =
      #|SELECT m.scope,m.actor,jsonb_array_length(m.basis->'trigger_ids'),o.thread_id,o.content,a.state
      #|FROM mandates m JOIN tickets t ON t.mandate_id=m.id JOIN assignments a ON a.ticket_id=t.id
      #|JOIN outbox_messages o ON o.ticket_id=t.id WHERE m.decision_id=$1
    let row = db.query_one(query, params=[accepted.decision_id])
    assert_eq((row.get(0) : String), "Please fix this")
    assert_eq((row.get(1) : String), "user")
    assert_eq((row.get(2) : Int32), 1)
    assert_eq((row.get(3) : Int64), a.thread_id)
    assert_eq((row.get(4) : String), "On it")
    assert_eq((row.get(5) : String), "pending")
    try
      @orchestration.route(
        db,
        router,
        eval_id=eval.id,
        trigger_id=late.trigger_id,
        Ignore(reason="late"),
      )
    catch {
      @orchestration.InactiveEval => ()
      err => raise err
    } noraise {
      _ => fail("arrival joined frozen batch")
    }
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=eval.id,
        trigger_id=b.trigger_id,
        Reply(text="answer"),
        evidence=[a.trigger_id],
      ),
    )
    @orchestration.finish_eval(db, router, eval.id)
    assert_eq(
      (
        db
        .query_one(
          "SELECT thread_id FROM outbox_messages WHERE content='answer'",
        )
        .get(0) : Int64),
      b.thread_id,
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT primary_trigger_id FROM decisions WHERE kind='unavailable'",
        )
        .get(0) : Int64),
      c.trigger_id,
    )
    assert_eq(
      (db.query_one("SELECT count(*) FROM decision_triggers").get(0) : Int64),
      4,
    )
    assert_eq(batch(db, router).triggers.map(t => t.id), [late.trigger_id])
  })
}

///|
async test "linked discussion is delivered to its Ticket and unowned discussion still honours mute" {
  with_channel((db, router, source) => {
    let a = request(db, source, "one")
    let eval = batch(db, router)
    let accepted = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=a.trigger_id,
      Accept(title="Job", acknowledgement=None),
    )
    @orchestration.finish_eval(db, router, eval.id)
    let ticket_id = accepted.ticket_id.unwrap()
    let follow = @async.with_task_group(group => {
      let other = group.spawn(() => ordinary(db, source, "follow"))
      let x = ordinary(db, source, "follow")
      let y = other.wait()
      assert_eq(x.trigger_id, y.trigger_id)
      assert_true(x.duplicate != y.duplicate)
      x.trigger_id
    })
    assert_eq((db.query_one("SELECT count(*) FROM inputs").get(0) : Int64), 2)
    assert_true(
      @orchestration.begin_eval(db, router, policy_version="v1") is None,
    )
    assert_true(
      db.query_opt(
        "SELECT id FROM triggers WHERE id=$1 AND available_at IS NULL",
        params=[follow],
      )
      is Some(_),
    )
    let dispositions = db.query_all(
      "SELECT ticket_id,owned,released_at IS NULL FROM trigger_dispositions WHERE trigger_id=$1",
      params=[follow],
    )
    assert_eq(dispositions.length(), 1)
    assert_eq((dispositions[0].get(0) : Int64), ticket_id)
    assert_true((dispositions[0].get(1) : Bool))
    assert_true((dispositions[0].get(2) : Bool))

    let noise = request_in_thread(db, source, "noise", "noise-explicit")
    let noise_first = batch(db, router)
    assert_eq(noise_first.triggers.map(t => t.id), [noise.trigger_id])
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=noise_first.id,
        trigger_id=noise.trigger_id,
        Reply(text="noted"),
      ),
    )
    @orchestration.finish_eval(db, router, noise_first.id)
    let noise_follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="noise",
      event_key="noise-follow",
      content="more noise",
      is_human=true,
    )
    ignore(
      db.execute("UPDATE triggers SET available_at=now() WHERE id=$1", params=[
        noise_follow.trigger_id,
      ]),
    )
    let noise_eval = batch(db, router)
    assert_eq(noise_eval.triggers.map(t => t.id), [noise_follow.trigger_id])
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=noise_eval.id,
        trigger_id=noise_follow.trigger_id,
        Mute(seconds=60),
      ),
    )
    @orchestration.finish_eval(db, router, noise_eval.id)
    let muted = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="noise",
      event_key="muted",
      content="muted",
      is_human=true,
    )
    assert_true(
      db.query_opt(
        "SELECT id FROM triggers WHERE id=$1 AND available_at IS NULL",
        params=[muted.trigger_id],
      )
      is Some(_),
    )
    let mention = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="noise",
      event_key="interrupt",
      content="@ds hi",
      is_human=true,
      addressed=Some(Mention),
    )
    let interrupt = batch(db, router)
    assert_eq(interrupt.triggers.map(t => t.id), [mention.trigger_id])
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=interrupt.id,
        trigger_id=mention.trigger_id,
        Reply(text="hi"),
      ),
    )
    @orchestration.finish_eval(db, router, interrupt.id)
    let thanks = ordinary(db, source, "thanks")
    assert_true(
      @orchestration.begin_eval(db, router, policy_version="v1") is None,
    )
    assert_eq(
      db
      .query_all("SELECT trigger_id FROM inputs ORDER BY id")
      .map(r => (r.get(0) : Int64)),
      [a.trigger_id, follow, thanks.trigger_id],
    )
  })
}

///|
async test "cross-Channel delegation rolls back and an explicit stop ends the linked work" {
  with_channel((db, router, source) => {
    let a = request(db, source, "one")
    let eval = batch(db, router)
    let ticket_id = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=a.trigger_id,
      Accept(title="Ticket", acknowledgement=None),
    ).ticket_id.unwrap()
    @orchestration.finish_eval(db, router, eval.id)
    let other = @channels.create_channel(
      db,
      channel_alias="other",
      name="Other",
    )
    let foreign = @orchestration.ensure_router(db, other)
    let source2 = @channels.create_source(
      db,
      channel_id=other,
      source_alias="other-chat",
      name="Chat",
      kind="dschat",
    )
    let separate = request(db, source2, "one")
    assert_false(separate.duplicate)
    assert_true(
      @orchestration.begin_eval(db, router, policy_version="v1") is None,
    )
    let candidate = batch(db, foreign)
    try
      @orchestration.route(
        db,
        foreign,
        eval_id=candidate.id,
        trigger_id=separate.trigger_id,
        Attach(ticket_id~),
      )
    catch {
      @orchestration.InactiveTicket => ()
      err => raise err
    } noraise {
      _ => fail("cross-Channel attachment")
    }
    ignore(
      @orchestration.route(
        db,
        foreign,
        eval_id=candidate.id,
        trigger_id=separate.trigger_id,
        Ignore(reason="not ours"),
      ),
    )
    let b = request_in_thread(db, source, "two", "two")
    let work_b = batch(db, router)
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=work_b.id,
        trigger_id=b.trigger_id,
        Attach(ticket_id~),
      ),
    )
    @orchestration.finish_eval(db, router, work_b.id)
    let c = request_in_thread(db, source, "three", "three")
    let work_c = batch(db, router)
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=work_c.id,
        trigger_id=c.trigger_id,
        Stop(ticket_id~, reason="cancelled"),
      ),
    )
    @orchestration.finish_eval(db, router, work_c.id)
    let sql =
      #|SELECT count(*) FROM tickets t JOIN assignments a ON a.ticket_id=t.id JOIN inputs i ON i.ticket_id=t.id
      #|WHERE t.id=$1 AND t.outcome='stopped' AND a.state='ended'
    assert_eq((db.query_one(sql, params=[ticket_id]).get(0) : Int64), 2)
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM thread_subscriptions WHERE ticket_id=$1",
          params=[ticket_id],
        )
        .get(0) : Int64),
      2,
    )
  })
}

///|
async test "policy changes and Router replacement requeue work; only one concurrent route wins" {
  with_channel((db, router, source_id) => {
    let first = request(db, source_id, "one")
    let original = batch(db, router)
    let begin_v2 = async fn(owner : @orchestration.Router) {
      @orchestration.begin_eval(db, owner, policy_version="v2").unwrap()
    }
    let revised = begin_v2(router)
    assert_not_eq(original.id, revised.id)
    try
      @orchestration.route(
        db,
        router,
        eval_id=original.id,
        trigger_id=first.trigger_id,
        Ignore(reason="stale"),
      )
    catch {
      @orchestration.InactiveEval => ()
      err => raise err
    } noraise {
      _ => fail("stale policy decided work")
    }
    ignore(
      db.execute("UPDATE agent_sessions SET status = 'ended' WHERE id = $1", params=[
        router.session_id,
      ]),
    )
    let replacement = @orchestration.ensure_router(db, router.channel_id)
    let current = begin_v2(replacement)
    assert_not_eq(current.id, revised.id)
    assert_eq(current.triggers[0].id, first.trigger_id)
    let accept = async fn() {
      try
        @orchestration.route(
          db,
          replacement,
          eval_id=current.id,
          trigger_id=first.trigger_id,
          Accept(title="Job", acknowledgement=None),
        )
      catch {
        @orchestration.InactiveEval => false
        err => raise err
      } noraise {
        _ => true
      }
    }
    @async.with_task_group(group => {
      let other = group.spawn(accept)
      let won = accept()
      assert_not_eq(won, other.wait())
    })
    assert_eq((db.query_one("SELECT count(*) FROM inputs").get(0) : Int64), 1)
  })
}

///|
async test "evals are scoped to one thread" {
  with_channel((db, router, source) => {
    let one = request_in_thread(db, source, "one", "one")
    let two = request_in_thread(db, source, "two", "two")
    let first = batch(db, router)
    assert_eq(first.thread_id, one.thread_id)
    assert_eq(first.triggers.map(t => t.id), [one.trigger_id])
    @orchestration.finish_eval(db, router, first.id)
    let second = batch(db, router)
    assert_eq(second.thread_id, two.thread_id)
    assert_eq(second.triggers.map(t => t.id), [two.trigger_id])
    @orchestration.finish_eval(db, router, second.id)
  })
}

///|
async test "follow-up replies stay scheduled after a direct answer completes without a Ticket" {
  with_channel((db, router, source) => {
    let mention = request_in_thread(db, source, "qa", "qa-root")
    let eval = batch(db, router)
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=eval.id,
        trigger_id=mention.trigger_id,
        Reply(text="answer"),
      ),
    )
    @orchestration.finish_eval(db, router, eval.id)
    assert_eq((db.query_one("SELECT count(*) FROM tickets").get(0) : Int64), 0)
    let follow = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="qa",
      event_key="followup",
      content="and what about the driver",
      is_human=true,
    )
    assert_true(
      db.query_opt(
        "SELECT id FROM triggers WHERE id=$1 AND available_at IS NOT NULL",
        params=[follow.trigger_id],
      )
      is Some(_),
    )
    ignore(
      db.execute(
        "UPDATE triggers SET available_at=now() WHERE available_at>now()",
      ),
    )
    let next = batch(db, router)
    assert_eq(next.triggers.map(t => t.id), [follow.trigger_id])
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=next.id,
        trigger_id=follow.trigger_id,
        Reply(text="the driver is upstream"),
      ),
    )
    @orchestration.finish_eval(db, router, next.id)
    let plain = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="never-engaged",
      event_key="plain",
      content="just chatting",
      is_human=true,
    )
    assert_true(
      db.query_opt(
        "SELECT id FROM triggers WHERE id=$1 AND available_at IS NULL",
        params=[plain.trigger_id],
      )
      is Some(_),
    )
  })
}

///|
async test "each Worker name dispatches on its own queue" {
  with_channel((db, router, source) => {
    ignore(
      db.execute(
        "INSERT INTO channel_worker_grants(channel_id,worker_name,description) VALUES($1,'ops','Operations')",
        params=[router.channel_id],
      ),
    )
    let backend = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: backend, }
    let a = request(db, source, "one")
    let first = batch(db, router)
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=first.id,
        trigger_id=a.trigger_id,
        Accept(title="A", acknowledgement=None),
        worker_name=Some("worker"),
        queues=Some(queues),
      ),
    )
    @orchestration.finish_eval(db, router, first.id)
    let b = request_in_thread(db, source, "two", "two")
    let second = batch(db, router)
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=second.id,
        trigger_id=b.trigger_id,
        Accept(title="B", acknowledgement=None),
        worker_name=Some("ops"),
        queues=Some(queues),
      ),
    )
    @orchestration.finish_eval(db, router, second.id)
    assert_eq(
      db
      .query_all(
        "SELECT queue_name FROM dschat_tasks WHERE task_name=$1 ORDER BY (args #>> '{}')::bigint",
        params=[@jobs.dispatch.name],
      )
      .map(row => (row.get(0) : String)),
      ["worker:worker", "worker:ops"],
    )
  })
}

///|
async test "Router handoff rolls back with failed initialization and resumes the same frozen Eval after commit" {
  with_channel((db, router, source) => {
    let trigger = request(db, source, "transfer")
    let work = batch(db, router)
    let rolled_back : Bool = try {
      db.with_transaction(tx => {
        ignore(@orchestration.handoff_router(tx, router, Some(work.id), "note"))
        raise Failure("initialization failed")
      })
      false
    } catch {
      Failure("initialization failed") => true
      err => raise err
    }
    assert_true(rolled_back)
    assert_eq(
      @orchestration.ensure_router(db, router.channel_id).session_id,
      router.session_id,
    )
    assert_eq(batch(db, router).id, work.id)
    let replacement = db.with_transaction(tx => {
      @orchestration.handoff_router(tx, router, Some(work.id), "note")
    })
    let resumed = @orchestration.ensure_router(db, router.channel_id)
    assert_eq(resumed.session_id, replacement.session_id)
    assert_not_eq(resumed.session_id, router.session_id)
    assert_eq(batch(db, resumed).id, work.id)
    ignore(
      @orchestration.route(
        db,
        resumed,
        eval_id=work.id,
        trigger_id=trigger.trigger_id,
        Ignore(reason="handled"),
      ),
    )
    @orchestration.finish_eval(db, resumed, work.id)
    assert_true(
      @orchestration.begin_eval(db, resumed, policy_version="v1") is None,
    )
  })
}
