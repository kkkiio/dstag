///|
async test "Web Ticket reads require current dschat membership on both routes" {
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
    let users =
      #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES
      #|('a','Alice','alice@example.test',true),('b','Bob','bob@example.test',true)
    ignore(db.execute(users))
    let channel = @dschat.create_channel(db, "a", "team")
    let source_id : Int64 = db
      .query_one("SELECT id FROM sources WHERE channel_id=$1", params=[channel])
      .get(0)
    let trigger = @orchestration.ingest(
      db,
      source_id~,
      thread_key="t",
      event_key="1",
      content="fix",
      is_human=true,
      addressed=Some(Mention),
    )
    let router = @orchestration.ensure_router(db, channel)
    let eval = @orchestration.begin_eval(db, router, policy_version="v1").unwrap()
    let result = @orchestration.route(
      db,
      router,
      eval_id=eval.id,
      trigger_id=trigger.trigger_id,
      Accept(title="Fix", acknowledgement=None),
    )
    let auth = @auth.Auth(@auth.MemoryCredentialStore(), bcrypt_cost=4)
    auth.set_password("b", identifier="bob@example.test", password="test")
    let app = @api.app(db, auth, @tasks.DummyBackend::new(), secure=false)
    defer app.close()
    let server = @moonback.listen(host="127.0.0.1", port=0)
    group.spawn_bg(no_wait=true, () => app.serve(server))
    let base = "http://127.0.0.1:\{server.addr.port()}/api"
    let url = "\{base}/channels/\{channel}/tickets"
    let (anonymous, _) = @http.get(url)
    assert_eq(anonymous.code, 401)
    let (login, _) = @http.post(
      "\{base}/login",
      Json::object({ "email": "bob@example.test", "password": "test" }).stringify(),
      headers={ "content-type": "application/json" },
    )
    guard login.cookies is [cookie] else { fail("expected login cookie") }
    let headers : Map[@http.CaseInsensitiveString, String] = {
      "cookie": "dstag=\{cookie.value}",
    }
    let detail = "\{url}/\{result.ticket_id.unwrap()}"
    let (denied, _) = @http.get(url, headers~)
    assert_eq(denied.code, 404)
    let (hidden, _) = @http.get(detail, headers~)
    assert_eq(hidden.code, 404)
    @dschat.add_member(db, "a", channel, "bob@example.test")
    let (forbidden, _) = @http.post(
      "\{base}/channels/\{channel}/settings",
      "{\"inspect\":true,\"purpose\":\"Private\"}",
      headers~,
    )
    assert_eq(forbidden.code, 403)
    assert_true(
      @dschat.list_channels(db, "b")
      is [{ "inspect": False, "purpose": "", .. }],
    )
    @dschat.update_settings(db, "a", channel, {
      "purpose": "  Release coordination  ",
      "routerPrompt": "Be concise",
      "showProgress": true,
    })
    @dschat.update_settings(db, "a", channel, { "inspect": true })
    try
      @dschat.update_settings(db, "a", channel, {
        "routerEnabled": false,
        "showProgress": "yes",
      })
    catch {
      @channels.InvalidRequest => ()
      e => raise e
    } noraise {
      _ => fail("invalid settings accepted")
    }
    assert_true(
      @dschat.list_channels(db, "a")
      is [
        {
          "routerEnabled": True,
          "routerPrompt": "Be concise",
          "showProgress": True,
          "inspect": True,
          ..
        },
      ],
    )
    assert_true(
      @dschat.list_channels(db, "b")
      is [
        {
          "purpose": "Release coordination",
          "routerPrompt": Null,
          "showProgress": True,
          ..
        },
      ],
    )
    assert_true(@dschat.list_channels(db, "b") is [{ "inspect": True, .. }])
    let (allowed, body) = @http.get(url, headers~)
    assert_eq(allowed.code, 200)
    assert_true(body.json() is [{ "title": "Fix", .. }])
    let (visible, item) = @http.get(detail, headers~)
    assert_eq(visible.code, 200)
    assert_true(item.json() is { "scope": "fix", .. })
    ignore(
      db.execute(
        "UPDATE dschat_channel_members SET dropped_at=now() WHERE user_id='b'",
      ),
    )
    let (revoked, _) = @http.get(url, headers~)
    assert_eq(revoked.code, 404)
    let (removed, _) = @http.get(detail, headers~)
    assert_eq(removed.code, 404)
  })
}

///|
async test "Server Agent access needs an explicit grant and keeps credentials out of Channel reads" {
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
    db.batch_execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")
    db.batch_execute(
      (
        #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES('a','Alice','alice@example.test',true)
      ),
    )
    let channel = @dschat.create_channel(db, "a", "ops", devin=false)
    let key_secret = Some("local-test-encryption-key")
    let patch : Json = { "serverAgent": true, "openCodeKey": "test-token" }
    try @dschat.update_settings(db, "a", channel, patch, key_secret~) catch {
      @dschat.Forbidden => ()
      e => raise e
    } noraise {
      _ => fail("unauthorized worker")
    }
    ignore(
      db.execute("INSERT INTO server_agent_grants(channel_id) VALUES($1)", params=[
        channel,
      ]),
    )
    @dschat.update_settings(db, "a", channel, patch, key_secret~)
    let channels = @dschat.list_channels(db, "a")
    assert_true(channels is [{ "serverAgent": True, "customKey": True, .. }])
    assert_false(Json::array(channels).stringify().contains("test-token"))
    assert_eq(
      (
        db
        .query_one(
          "SELECT enabled[1] FROM channel_workers WHERE channel_id=$1",
          params=[channel],
        )
        .get(0) : String),
      "server_agent",
    )
    @dschat.update_settings(
      db,
      "a",
      channel,
      { "openCodeKey": "", "serverAgent": false },
      key_secret~,
    )
    assert_true(
      @dschat.list_channels(db, "a")
      is [{ "serverAgent": False, "customKey": False, .. }],
    )
  })
}
