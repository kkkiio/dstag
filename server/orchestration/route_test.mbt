///|
async fn with_channel(
  run : async (@database.DB, @orchestration.Router, Int64) -> Unit,
) -> Unit {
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
    let channel_id = @channels.create_channel(
      db,
      channel_alias="team",
      name="Team",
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
async fn request(
  db : @database.DB,
  source_id : Int64,
  key : String,
) -> @orchestration.IntakeResult {
  @orchestration.ingest(
    db,
    source_id~,
    thread_key=key,
    event_key=key,
    content="Please fix this",
    actor=Some("user"),
    is_human=true,
    addressed=Some(Mention),
  )
}

///|
async fn batch(
  db : @database.DB,
  router : @orchestration.Router,
  thread_id : Int64,
) -> @orchestration.Eval {
  guard @orchestration.begin_eval(db, router, thread_id~, policy_version="v1")
    is Some(eval) else {
    fail("expected an Eval")
  }
  eval
}

///|
async test "accept freezes the mandate, catches up in-flight arrivals and delivers follow-ups once" {
  with_channel((db, router, source_id) => {
    let context = @orchestration.ingest(
      db,
      source_id~,
      thread_key="one",
      event_key="context",
      content="details",
      is_human=false,
      occurred_at=Some("2026-01-01T00:00:00Z"),
    )
    let first = request(db, source_id, "one")
    assert_eq(context.thread_id, first.thread_id)
    let eval = batch(db, router, first.thread_id)
    assert_eq(eval.primary_trigger_id, first.trigger_id)
    assert_eq(eval.triggers.length(), 2)
    let late = @orchestration.ingest(
      db,
      source_id~,
      thread_key="one",
      event_key="late",
      content="another detail",
      is_human=true,
    )
    assert_eq(late.inputs_created, 0)
    let resumed = batch(
      db,
      @orchestration.ensure_router(db, router.channel_id),
      first.thread_id,
    )
    assert_eq(resumed.id, eval.id)
    assert_eq(resumed.triggers.length(), 2)
    let result = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      Accept(title="Fix", acknowledgement=Some("On it")),
    )
    let sql =
      #|SELECT t.id, a.id, m.scope, m.actor, jsonb_array_length(m.basis->'trigger_ids'),
      #|       o.content, o.status
      #|FROM decisions d JOIN tickets t ON t.decision_id = d.id
      #|JOIN mandates m ON m.id = t.mandate_id AND m.decision_id = d.id
      #|JOIN assignments a ON a.ticket_id = t.id AND a.state = 'pending'
      #|JOIN outbox_messages o ON o.ticket_id = t.id
      #|WHERE d.id = $1 AND d.kind = 'accept' AND m.policy_version = 'v1'
    let row = db.query_one(sql, params=[result.decision_id])
    assert_eq(result.ticket_id, Some(row.get(0)))
    assert_eq(result.assignment_id, Some(row.get(1)))
    assert_eq((row.get(2) : String), "Please fix this")
    assert_eq((row.get(3) : String), "user")
    assert_eq((row.get(4) : Int32), 2)
    assert_eq((row.get(5) : String), "On it")
    assert_eq((row.get(6) : String), "pending")
    try
      @orchestration.route(db, router, eval_id=eval.id, Ignore(reason="retry"))
    catch {
      @orchestration.InactiveEval => ()
      err => raise err
    } noraise {
      _ => fail("second decision accepted")
    }
    let send = async fn() {
      @orchestration.ingest(
        db,
        source_id~,
        thread_key="one",
        event_key="follow",
        content="follow-up",
        is_human=true,
      )
    }
    let follow = @async.with_task_group(group => {
      let other = group.spawn(send)
      let a = send()
      let b = other.wait()
      assert_eq(a.trigger_id, b.trigger_id)
      assert_true(a.duplicate != b.duplicate)
      assert_eq(a.inputs_created + b.inputs_created, 1)
      a.trigger_id
    })
    let inputs = db.query_all(
      "SELECT trigger_id FROM inputs WHERE ticket_id = $1 ORDER BY id",
      params=[result.ticket_id],
    )
    assert_eq(inputs.map(row => (row.get(0) : Int64)), [
      context.trigger_id,
      first.trigger_id,
      late.trigger_id,
      follow,
    ])
    assert_true(
      @orchestration.begin_eval(
        db,
        router,
        thread_id=first.thread_id,
        policy_version="v1",
      )
      is None,
    )
  })
}

///|
async test "routing checks Channel ownership, rolls back invalid targets and stops execution" {
  with_channel((db, router, source_id) => {
    let origin = request(db, source_id, "a")
    let eval = batch(db, router, origin.thread_id)
    let result = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      Accept(title="Ticket", acknowledgement=None),
    )
    let ticket_id = result.ticket_id.unwrap()
    let other = @channels.create_channel(
      db,
      channel_alias="other",
      name="Other",
    )
    let foreign = @orchestration.ensure_router(db, other)
    let source = @channels.create_source(
      db,
      channel_id=other,
      source_alias="other-chat",
      name="Chat",
      kind="dschat",
    )
    let separate = request(db, source, "a")
    assert_false(separate.duplicate)
    try batch(db, router, separate.thread_id) catch {
      @orchestration.InactiveThread => ()
      err => raise err
    } noraise {
      _ => fail("cross-Channel Eval")
    }
    let candidate = batch(db, foreign, separate.thread_id)
    try
      @orchestration.route(
        db,
        foreign,
        eval_id=candidate.id,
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
        Ignore(reason="not ours"),
      ),
    )
    let attach = batch(db, router, request(db, source_id, "b").thread_id)
    ignore(
      @orchestration.route(db, router, eval_id=attach.id, Attach(ticket_id~)),
    )
    let stop = batch(db, router, request(db, source_id, "c").thread_id)
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=stop.id,
        Stop(ticket_id~, reason="cancelled"),
      ),
    )
    let sql =
      #|SELECT count(*) FROM tickets t JOIN assignments a ON a.ticket_id = t.id
      #|JOIN inputs i ON i.ticket_id = t.id
      #|WHERE t.id = $1 AND t.outcome = 'stopped' AND a.state = 'ended'
    assert_eq((db.query_one(sql, params=[ticket_id]).get(0) : Int64), 2)
    let later = @orchestration.ingest(
      db,
      source_id~,
      thread_key="b",
      event_key="bot",
      content="note",
      is_human=false,
      addressed=Some(Direct),
    )
    assert_eq(later.inputs_created, 0)
    let inferred = batch(db, router, later.thread_id)
    assert_true(inferred.strength is Inferred)
    try
      @orchestration.route(
        db,
        router,
        eval_id=inferred.id,
        Accept(title="Bot", acknowledgement=None),
      )
    catch {
      @orchestration.AssessmentRequired => ()
      err => raise err
    } noraise {
      _ => fail("bot authorized work")
    }
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=inferred.id,
        Ignore(reason="bot"),
      ),
    )
  })
}

///|
async test "policy changes and Router replacement requeue work; only one concurrent route wins" {
  with_channel((db, router, source_id) => {
    let first = request(db, source_id, "one")
    let original = batch(db, router, first.thread_id)
    let begin_v2 = async fn(owner : @orchestration.Router) {
      @orchestration.begin_eval(
        db,
        owner,
        thread_id=first.thread_id,
        policy_version="v2",
      ).unwrap()
    }
    let revised = begin_v2(router)
    assert_not_eq(original.id, revised.id)
    try
      @orchestration.route(
        db,
        router,
        eval_id=original.id,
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
    assert_eq(current.primary_trigger_id, first.trigger_id)
    let accept = async fn() {
      try
        @orchestration.route(
          db,
          replacement,
          eval_id=current.id,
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
