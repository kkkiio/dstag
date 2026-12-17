///|
async test "Account settings show only verified passkey dates for the signed-in user" {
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

    let keys =
      #|INSERT INTO credentials(user_id,kind,identifier,secret,verified,created_at,last_used_at) VALUES
      #|('a','passkey','a-key','a-secret',true,1,0),
      #|('b','passkey','b-key','b-secret',true,2,3),
      #|('b','passkey','another','other-secret',true,4,0),
      #|('b','passkey','unverified','inactive',false,5,0)
    ignore(db.execute(keys))
    let auth = @auth.Auth(@auth.MemoryCredentialStore(), bcrypt_cost=4)
    auth.set_password("b", identifier="bob@example.test", password="test")
    let app = @api.app(db, auth, @tasks.DummyBackend::new(), secure=false)
    defer app.close()
    let server = @moonback.listen(host="127.0.0.1", port=0)
    group.spawn_bg(no_wait=true, () => app.serve(server))
    let base = "http://127.0.0.1:\{server.addr.port()}/api"
    let url = "\{base}/me/passkeys"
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

    let (response, body) = @http.get(url, headers~)
    assert_eq(response.code, 200)
    assert_eq(body.json(), [
      { "createdAt": 4, "lastUsedAt": null },
      { "createdAt": 2, "lastUsedAt": 3 },
    ])
  })
}
