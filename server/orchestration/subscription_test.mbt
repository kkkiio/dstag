///|
async test "subscriptions deliver context and bot events without suppressing Eval" {
  with_channel((db, router, source) => {
    let a = request(db, source, "one")
    let eval = batch(db, router)
    let ticket = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=a.trigger_id,
      Accept(title="Fix redirect after login", acknowledgement=None),
    ).ticket_id.unwrap()
    @orchestration.finish_eval(db, router, eval.id)
    let related = request_in_thread(db, source, "related", "related")
    let related_eval = batch(db, router)
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=related_eval.id,
        trigger_id=related.trigger_id,
        Ignore(reason="context only"),
      ),
    )
    @orchestration.finish_eval(db, router, related_eval.id)
    ignore(
      db.execute(
        "INSERT INTO thread_subscriptions(thread_id,ticket_id,kind) VALUES($1,$2,'context')",
        params=[related.thread_id, ticket],
      ),
    )
    let context_message = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="related",
      event_key="context-update",
      content="支付超时仍复现",
      is_human=true,
      addressed=Some(Mention),
    )
    let disposition = db.query_one(
      "SELECT i.is_context,d.owned,t.available_at IS NOT NULL FROM inputs i JOIN trigger_dispositions d ON d.input_id=i.id JOIN triggers t ON t.id=d.trigger_id WHERE d.trigger_id=$1",
      params=[context_message.trigger_id],
    )
    assert_true((disposition.get(0) : Bool))
    assert_false((disposition.get(1) : Bool))
    assert_true((disposition.get(2) : Bool))
    let context_eval = batch(db, router)
    assert_eq(context_eval.triggers.map(t => t.id), [context_message.trigger_id])
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=context_eval.id,
        trigger_id=context_message.trigger_id,
        Ignore(reason="still assessed"),
      ),
    )
    @orchestration.finish_eval(db, router, context_eval.id)

    let bot = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="one",
      event_key="ci-failed",
      content="tests failed on PR #18",
      is_human=false,
    )
    let bot_row = db.query_one(
      "SELECT i.is_context,d.owned FROM inputs i JOIN trigger_dispositions d ON d.input_id=i.id WHERE d.trigger_id=$1",
      params=[bot.trigger_id],
    )
    assert_false((bot_row.get(0) : Bool))
    assert_false((bot_row.get(1) : Bool))
    ignore(
      db.execute("UPDATE triggers SET available_at=now() WHERE id=$1", params=[
        bot.trigger_id,
      ]),
    )
    let bot_eval = batch(db, router)
    assert_eq(bot_eval.triggers.map(t => t.id), [bot.trigger_id])
    @orchestration.finish_eval(db, router, bot_eval.id)
  })
}

///|
async test "handback releases one owned follow-up and refuses reattaching it to the same Ticket" {
  with_channel((db, router, source) => {
    let a = request(db, source, "one")
    let eval = batch(db, router)
    let accepted = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=a.trigger_id,
      Accept(title="Fix redirect after login", acknowledgement=None),
    )
    @orchestration.finish_eval(db, router, eval.id)
    let ticket = accepted.ticket_id.unwrap()
    let assignment = accepted.assignment_id.unwrap()
    let follow = ordinary(db, source, "change-signup-copy")

    let input : Int64 = db
      .query_one("SELECT id FROM inputs WHERE ticket_id=$1 AND trigger_id=$2", params=[
        ticket,
        follow.trigger_id,
      ])
      .get(0)
    ignore(
      db.execute(
        "UPDATE inputs SET claimed_at=now(),claimed_by_assignment_id=$2 WHERE id=$1",
        params=[input, assignment],
      ),
    )
    let released = @orchestration.handback(
      db,
      assignment_id=assignment,
      input_id=input,
      reason="注册页文案不属于登录跳转修复范围",
    )
    assert_false(released.already)
    assert_true(released.eval_queued)
    assert_eq(released.remaining_owners, 0)
    let stored = db.query_one(
      "SELECT handed_back_at IS NOT NULL,handback_reason FROM trigger_dispositions WHERE trigger_id=$1 AND ticket_id=$2",
      params=[follow.trigger_id, ticket],
    )
    assert_true((stored.get(0) : Bool))
    assert_eq(
      (stored.get(1) : String),
      "注册页文案不属于登录跳转修复范围",
    )
    let repeated = @orchestration.handback(
      db,
      assignment_id=assignment,
      input_id=input,
      reason="注册页文案不属于登录跳转修复范围",
    )
    assert_true(repeated.already)
    let retry = batch(db, router)
    assert_eq(retry.triggers.map(t => t.id), [follow.trigger_id])
    try
      @orchestration.route(
        db,
        router,
        eval_id=retry.id,
        trigger_id=follow.trigger_id,
        Attach(ticket_id=ticket),
      )
    catch {
      @orchestration.InactiveTicket => ()
      err => raise err
    } noraise {
      _ => fail("a handed-back message was attached to the same Ticket")
    }
    @orchestration.finish_eval(db, router, retry.id)
  })
}

///|
async test "normal ended Tickets keep subscriptions while stopped Tickets receive no Input" {
  with_channel((db, router, source) => {
    let a = request(db, source, "one")
    let eval = batch(db, router)
    let ticket = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=a.trigger_id,
      Accept(title="Fix redirect after login", acknowledgement=None),
    ).ticket_id.unwrap()
    @orchestration.finish_eval(db, router, eval.id)
    ignore(
      db.execute(
        "UPDATE tickets SET status='ended',ended_at=now(),ended_by='executor',outcome='completed' WHERE id=$1",
        params=[ticket],
      ),
    )
    let ended_follow = ordinary(db, source, "ended-follow")
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM inputs WHERE trigger_id=$1", params=[
          ended_follow.trigger_id,
        ])
        .get(0) : Int64),
      0L,
    )
    ignore(
      db.execute("UPDATE triggers SET available_at=now() WHERE id=$1", params=[
        ended_follow.trigger_id,
      ]),
    )
    let ended_eval = batch(db, router)
    assert_eq(ended_eval.triggers.map(t => t.id), [ended_follow.trigger_id])
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=ended_eval.id,
        trigger_id=ended_follow.trigger_id,
        Ignore(reason="not resumed in this change"),
      ),
    )
    @orchestration.finish_eval(db, router, ended_eval.id)
    ignore(
      db.execute(
        "UPDATE tickets SET outcome='stopped',ended_by='human' WHERE id=$1",
        params=[ticket],
      ),
    )
    let stopped = request_in_thread(db, source, "one", "stop-follow")
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM inputs WHERE trigger_id=$1", params=[
          stopped.trigger_id,
        ])
        .get(0) : Int64),
      0L,
    )
    let stopped_eval = batch(db, router)
    assert_eq(stopped_eval.triggers.map(t => t.id), [stopped.trigger_id])
    @orchestration.finish_eval(db, router, stopped_eval.id)
  })
}

///|
async test "one stop request ends every open owner of the follow-up" {
  with_channel((db, router, source) => {
    let first = request_in_thread(db, source, "shared", "first")
    let first_eval = batch(db, router)
    let accepted = @orchestration.route(
      db,
      router,
      eval_id=first_eval.id,
      trigger_id=first.trigger_id,
      Accept(title="Fix redirect", acknowledgement=None),
    )
    @orchestration.finish_eval(db, router, first_eval.id)
    let ticket_a = accepted.ticket_id.unwrap()
    let assignment_a = accepted.assignment_id.unwrap()
    let second = request_in_thread(db, source, "shared", "second")
    let owned_input : Int64 = db
      .query_one("SELECT id FROM inputs WHERE ticket_id=$1 AND trigger_id=$2", params=[
        ticket_a,
        second.trigger_id,
      ])
      .get(0)
    ignore(
      db.execute(
        "UPDATE inputs SET claimed_at=now(),claimed_by_assignment_id=$2 WHERE id=$1",
        params=[owned_input, assignment_a],
      ),
    )
    ignore(
      @orchestration.handback(
        db,
        assignment_id=assignment_a,
        input_id=owned_input,
        reason="不属于第一张工单",
      ),
    )
    let second_eval = batch(db, router)
    assert_eq(second_eval.triggers.map(t => t.id), [second.trigger_id])
    ignore(
      @orchestration.route(
        db,
        router,
        eval_id=second_eval.id,
        trigger_id=second.trigger_id,
        Accept(title="Check Safari", acknowledgement=None),
      ),
    )
    @orchestration.finish_eval(db, router, second_eval.id)
    let tickets : Array[Int64] = db
      .query_all("SELECT id FROM tickets ORDER BY id", params=[])
      .map(row => row.get(0))
    assert_eq(tickets.length(), 2)
    let stop = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="shared",
      event_key="stop",
      content="别做了",
      is_human=true,
      actor=Some("user"),
    )
    let pending = @orchestration.ingest(
      db,
      source_id=source,
      thread_key="shared",
      event_key="pending",
      content="还有别的吗",
      is_human=true,
      actor=Some("user"),
    )
    let owners : Int64 = db
      .query_one(
        "SELECT count(*) FROM trigger_dispositions WHERE trigger_id=$1 AND owned AND released_at IS NULL",
        params=[stop.trigger_id],
      )
      .get(0)
    assert_eq(owners, 2)
    let notice = @orchestration.next_notice(db, router.channel_id).unwrap()
    assert_eq(notice.trigger_id, stop.trigger_id)
    let result = @orchestration.stop_owned(
      db,
      router,
      policy_version="v1",
      notice_id=notice.id,
      reason="已按要求停止",
    )
    assert_eq(result.ticket_id, Some(tickets[0]))
    let stopped : Array[String] = db
      .query_all("SELECT status FROM tickets WHERE id IN ($1,$2) ORDER BY id", params=[
        tickets[0],
        tickets[1],
      ])
      .map(row => (row.get(0) : String))
    assert_eq(stopped, ["ended", "ended"])
    let decisions : Int64 = db
      .query_one(
        "SELECT count(*) FROM decisions WHERE primary_trigger_id=$1 AND kind='stop'",
        params=[stop.trigger_id],
      )
      .get(0)
    assert_eq(decisions, 1)
    let unhandled : Int64 = db
      .query_one(
        "SELECT count(*) FROM router_notices WHERE handled_at IS NULL",
        params=[],
      )
      .get(0)
    assert_eq(unhandled, 0)
    let pending_available : Bool = db
      .query_one("SELECT available_at IS NOT NULL FROM triggers WHERE id=$1", params=[
        pending.trigger_id,
      ])
      .get(0)
    assert_true(pending_available)
    let stop_available : Bool = db
      .query_one("SELECT available_at IS NOT NULL FROM triggers WHERE id=$1", params=[
        stop.trigger_id,
      ])
      .get(0)
    assert_false(stop_available)
  })
}
