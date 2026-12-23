///|
async test "Web Ticket reads require current dschat membership on both routes" {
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
    let channel = @dschat.create_channel(db, "a", "team")
    @dschat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "reviewer": { "add": true } } },
      catalog={ "reviewer": { snapshot: {}, channel_managed: true, } },
    )
    let source_id : Int64 = db
      .query_one("SELECT id FROM sources WHERE channel_id=$1", params=[channel])
      .get(0)
    let event = @orchestration.ingest(
      db,
      source_id~,
      thread_key="t",
      event_key="1",
      content="fix",
      is_human=true,
      addressed=Some(Mention),
    )
    let servant = @orchestration.ensure_servant(db, channel)
    let batch = @orchestration.begin_batch(db, servant, event.thread_id).unwrap()
    let result = @orchestration.route(
      db,
      servant,
      thread_id=batch.thread_id,
      event_id=event.event_id,
      @orchestration.CreateTicket(
        title="Fix",
        brief=Some("fix"),
        acknowledgement=None,
      ),
    )
    @orchestration.finish_batch(
      db,
      servant,
      batch.thread_id,
      batch.max_event_id,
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
      "{\"inspect\":true,\"wiki\":true,\"purpose\":\"Private\"}",
      headers~,
    )
    assert_eq(forbidden.code, 403)
    assert_true(
      @dschat.list_channels(db, "b")
      is [{ "inspect": False, "wiki": False, "purpose": "", .. }],
    )
    @dschat.update_settings(db, "a", channel, {
      "purpose": "  Release coordination  ",
      "servantPrompt": "Be concise",
      "showProgress": true,
    })
    @dschat.update_settings(db, "a", channel, { "wiki": true })
    assert_true(
      @dschat.list_channels(db, "b") is [{ "inspect": False, "wiki": True, .. }],
    )
    @dschat.update_settings(db, "a", channel, { "inspect": true })
    try
      @dschat.update_settings(db, "a", channel, {
        "servantEnabled": false,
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
          "servantEnabled": True,
          "servantPrompt": "Be concise",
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
          "servantPrompt": Null,
          "showProgress": True,
          ..
        },
      ],
    )
    assert_true(@dschat.list_channels(db, "b") is [{ "inspect": True, .. }])
    @dschat.update_settings(db, "a", channel, { "wiki": false })
    assert_true(
      @dschat.list_channels(db, "b") is [{ "inspect": True, "wiki": False, .. }],
    )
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
