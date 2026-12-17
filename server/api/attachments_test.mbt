///|
async fn login_headers(
  base : String,
  email : String,
  password : String,
) -> Map[@http.CaseInsensitiveString, String] {
  let (response, _) = @http.post(
    base + "/api/login",
    Json::object({ "email": email, "password": password }).stringify(),
    headers={ "content-type": "application/json" },
  )
  guard response.code == 200 && response.cookies is [cookie] else {
    fail("login failed")
  }
  let headers : Map[@http.CaseInsensitiveString, String] = {
    "cookie": "dstag=\{cookie.value}",
  }
  headers
}

///|
async fn create_upload_ticket(
  origin : String,
  headers : Map[@http.CaseInsensitiveString, String],
  channel : Int64,
  name : String,
  content_type : String,
  size : Int64,
) -> Json {
  let payload = Json::object({
    "name": name,
    "content_type": content_type,
    "size": Json::number(size.to_double()),
  })
  let (response, body) = @http.post(
    "\{origin}/api/channels/\{channel}/uploads",
    payload.stringify(),
    headers~,
  )
  guard response.code == 200 else {
    fail("upload ticket failed with \{response.code}")
  }
  body.json()
}

///|
async fn upload_image(
  origin : String,
  headers : Map[@http.CaseInsensitiveString, String],
  channel : Int64,
  name : String,
  content_type : String,
  bytes : Bytes,
) -> Json {
  let ticket = create_upload_ticket(
    origin,
    headers,
    channel,
    name,
    content_type,
    bytes.length().to_int64(),
  )
  guard ticket is { "upload_url": String(url), .. } else {
    fail("missing upload url")
  }
  let (uploaded, _) = @http.put(origin + url, bytes, headers={
    "content-type": content_type,
  })
  guard uploaded.code == 200 else {
    fail("presigned upload failed with \{uploaded.code}")
  }
  ticket
}

///|
async fn post_message(
  origin : String,
  headers : Map[@http.CaseInsensitiveString, String],
  channel : Int64,
  payload : Json,
) -> (Int32, Json) {
  let (response, body) = @http.post(
    "\{origin}/api/channels/\{channel}/messages",
    payload.stringify(),
    headers~,
  )
  (response.code, body.json())
}

///|
async test "image attachments upload bind download and preserve old events" {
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
    ignore(
      db.execute(
        (
          #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES
          #|('a','Alice','alice@example.test',true),('b','Bob','bob@example.test',true)
        ),
      ),
    )
    let channel = @dschat.create_channel(db, "a", "team")
    let root = @fs.tmpdir(prefix="dstag-attachments-")
    defer @async.protect_from_cancel(() => {
      @fs.rmdir(root, recursive=true, allow_missing=true)
    })
    let store = @pg_files.new_file_store(
      db,
      root~,
      key="test-key",
      url_prefix="/api/files",
      default_expires=60_000,
    )
    let auth = @auth.Auth(@auth.MemoryCredentialStore(), bcrypt_cost=4)
    auth.set_password("a", identifier="alice@example.test", password="test")
    auth.set_password("b", identifier="bob@example.test", password="test")
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let app = @api.app(db, auth, queue, secure=false, files=Some(store))
    defer app.close()
    let server = @moonback.listen(host="127.0.0.1", port=0)
    group.spawn_bg(no_wait=true, () => app.serve(server))
    let origin = "http://127.0.0.1:\{server.addr.port()}"
    let alice = login_headers(origin, "alice@example.test", "test")
    let bob = login_headers(origin, "bob@example.test", "test")
    let png = b"\x89PNG\r\n\x1a\nfake-png"
    let ticket = upload_image(
      origin, alice, channel, " photo.png ", "image/png", png,
    )
    guard ticket
      is {
        "id": String(upload_id),
        "upload_url": String(upload_url),
        "method": "PUT",
        "headers": { "Content-Type": "image/png", .. },
        "expires_at": Number(expires, ..),
        ..
      } &&
      upload_url.has_prefix("/api/files/put/") &&
      expires > 0.0 else {
      fail("invalid upload ticket")
    }
    let (empty_code, empty_body) = post_message(origin, alice, channel, {
      "content": "",
      "attachments": [upload_id],
    })
    assert_eq(empty_code, 200)
    guard empty_body is { "id": String(message_id), .. } else {
      fail("missing message id")
    }
    let message : Int64 = @string.parse_int64(message_id)
    let second_png = b"\x89PNG\r\n\x1a\nsecond"
    let second = upload_image(
      origin, alice, channel, "second.png", "image/png", second_png,
    )
    guard second is { "id": String(second_id), .. } else {
      fail("missing second upload id")
    }
    let (second_code, second_body) = post_message(origin, alice, channel, {
      "content": "searchable image",
      "attachments": [second_id],
    })
    assert_eq(second_code, 200)
    guard second_body is { "id": String(second_message), .. } else {
      fail("missing second message id")
    }
    let (list_response, list_body) = @http.get(
      "\{origin}/api/channels/\{channel}/messages",
      headers=alice,
    )
    assert_eq(list_response.code, 200)
    guard list_body.json() is Array(list) && list.length() == 2 else {
      fail("unexpected message list")
    }
    assert_true(
      list
      is [
        {
          "id": String(listed_second_message),
          "attachments": [
            {
              "id": String(listed_second_aid),
              "name": "second.png",
              "content_type": "image/png",
              "size": Number(listed_second_size, ..),
              "url": String(listed_second_url),
              ..
            },
          ],
          ..
        },
        {
          "id": String(listed_first_message),
          "content": "",
          "attachments": [
            {
              "id": String(listed_first_aid),
              "name": "photo.png",
              "content_type": "image/png",
              "size": Number(listed_first_size, ..),
              "url": String(listed_first_url),
              ..
            },
          ],
          ..
        },
      ] &&
      listed_second_message == second_message &&
      listed_second_aid == second_id &&
      listed_second_size.to_int64() == second_png.length().to_int64() &&
      listed_second_url == "/api/channels/\{channel}/attachments/\{second_id}" &&
      listed_first_message == message_id &&
      listed_first_aid == upload_id &&
      listed_first_size.to_int64() == png.length().to_int64() &&
      listed_first_url == "/api/channels/\{channel}/attachments/\{upload_id}",
    )
    let (search_response, search_body) = @http.get(
      "\{origin}/api/channels/\{channel}/messages?q=searchable",
      headers=alice,
    )
    assert_eq(search_response.code, 200)
    assert_true(
      search_body.json()
      is [{ "id": String(id), "attachments": [{ "id": String(aid), .. }], .. }] &&
      id == second_message &&
      aid == second_id,
    )
    let image_url = "\{origin}/api/channels/\{channel}/attachments/\{upload_id}"
    let (hidden, _) = @http.get(image_url, headers=bob)
    assert_eq(hidden.code, 404)
    let (missing, _) = @http.get(
      "\{origin}/api/channels/\{channel}/attachments/missing",
      headers=alice,
    )
    assert_eq(missing.code, 404)
    @dschat.add_member(db, "a", channel, "bob@example.test")
    let (image_response, image_body) = @http.get(image_url, headers=bob)
    assert_eq(image_response.code, 200)
    assert_eq(image_body.binary(), png)
    assert_eq(image_response.headers.get("content-type"), Some("image/png"))
    assert_eq(
      image_response.headers.get("content-length"),
      Some(png.length().to_string()),
    )
    assert_eq(
      image_response.headers.get("cache-control"),
      Some("private, max-age=3600"),
    )
    assert_eq(
      image_response.headers.get("x-content-type-options"),
      Some("nosniff"),
    )
    let pending_png = b"\x89PNG\r\n\x1a\npending"
    let pending = upload_image(
      origin, alice, channel, "pending.png", "image/png", pending_png,
    )
    guard pending is { "id": String(pending_id), .. } else {
      fail("missing pending id")
    }
    let (denied_delete, _) = @http.request(
      "\{origin}/api/channels/\{channel}/uploads/\{pending_id}",
      @http.RequestMethod::Delete,
      bob,
      "",
    )
    assert_eq(denied_delete.code, 404)
    let (deleted, deleted_body) = @http.request(
      "\{origin}/api/channels/\{channel}/uploads/\{pending_id}",
      @http.RequestMethod::Delete,
      alice,
      "",
    )
    assert_eq(deleted.code, 200)
    assert_eq(deleted_body.json(), { "ok": true })
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM dschat_attachments WHERE id=$1", params=[
          pending_id,
        ])
        .get(0) : Int64),
      0L,
    )
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM file_objects WHERE key=$1", params=[
          "attachments/\{pending_id}",
        ])
        .get(0) : Int64),
      0L,
    )
    let (bound_delete, _) = @http.request(
      "\{origin}/api/channels/\{channel}/uploads/\{upload_id}",
      @http.RequestMethod::Delete,
      alice,
      "",
    )
    assert_eq(bound_delete.code, 404)
    assert_true(store.exists(key="attachments/\{upload_id}"))
    let images = @attachments.load_base64(db, store, [message])
    assert_eq(images.length(), 1)
    let image = images[0]
    assert_eq(image.id, upload_id)
    assert_eq(image.message_id, message)
    assert_eq(image.name, "photo.png")
    assert_eq(image.content_type, "image/png")
    assert_eq(image.size, png.length().to_int64())
    assert_eq(image.base64, @base64.encode(png))
    let task_args : Json = db
      .query_one(
        "SELECT args FROM dschat_tasks WHERE task_name='dschat.message_created' AND args->>'id'=$1",
        params=[message_id],
      )
      .get(0)
    assert_true(
      task_args is { "attachments": Array(ids), .. } &&
      ids is [String(id)] &&
      id == upload_id,
    )
    let worker = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @source_dschat.handler(db),
    ])
    assert_true(worker.run_once())
    assert_true(worker.run_once())
    let meta : Json = db
      .query_one("SELECT meta FROM triggers WHERE meta->>'message_id'=$1", params=[
        message_id,
      ])
      .get(0)
    assert_true(
      meta is { "message_id": String(mid), "attachments": Array(ids), .. } &&
      mid == message_id &&
      ids is [String(id)] &&
      id == upload_id,
    )
    let (plain_code, plain_body) = post_message(origin, alice, channel, {
      "content": "plain text",
    })
    assert_eq(plain_code, 200)
    guard plain_body is { "id": String(plain_id), .. } else {
      fail("missing plain message id")
    }
    let (plain_list, plain_list_body) = @http.get(
      "\{origin}/api/channels/\{channel}/messages",
      headers=alice,
    )
    assert_eq(plain_list.code, 200)
    assert_true(
      plain_list_body.json()
      is [{ "id": String(id), "attachments": [], .. }, ..] &&
      id == plain_id,
    )
    let plain_args : Json = db
      .query_one(
        "SELECT args FROM dschat_tasks WHERE task_name='dschat.message_created' AND args->>'id'=$1",
        params=[plain_id],
      )
      .get(0)
    assert_true(plain_args is { "id": String(id), .. } && id == plain_id)
    assert_false(plain_args is { "attachments": _, .. })
    assert_true(worker.run_once())
    let plain_meta : Json = db
      .query_one("SELECT meta FROM triggers WHERE meta->>'message_id'=$1", params=[
        plain_id,
      ])
      .get(0)
    assert_true(
      plain_meta is { "message_id": String(id), .. } && id == plain_id,
    )
    assert_false(plain_meta is { "attachments": _, .. })
  })
}

///|
async test "attachment validation rejects invalid uploads and rolls back failed binding" {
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
    ignore(
      db.execute(
        (
          #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES
          #|('a','Alice','alice@example.test',true),('b','Bob','bob@example.test',true),('c','Carol','carol@example.test',true)
        ),
      ),
    )
    let channel = @dschat.create_channel(db, "a", "team")
    let other = @dschat.create_channel(db, "a", "other")
    @dschat.add_member(db, "a", channel, "bob@example.test")
    ignore(
      db.execute(
        "INSERT INTO dschat_channel_members(channel_id,user_id,role) VALUES($1,'c','guest')",
        params=[channel],
      ),
    )
    let root = @fs.tmpdir(prefix="dstag-attachments-")
    defer @async.protect_from_cancel(() => {
      @fs.rmdir(root, recursive=true, allow_missing=true)
    })
    let store = @pg_files.new_file_store(
      db,
      root~,
      key="test-key",
      url_prefix="/api/files",
      default_expires=60_000,
    )
    let auth = @auth.Auth(@auth.MemoryCredentialStore(), bcrypt_cost=4)
    auth.set_password("a", identifier="alice@example.test", password="test")
    auth.set_password("b", identifier="bob@example.test", password="test")
    auth.set_password("c", identifier="carol@example.test", password="test")
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let app = @api.app(db, auth, queue, secure=false, files=Some(store))
    defer app.close()
    let server = @moonback.listen(host="127.0.0.1", port=0)
    group.spawn_bg(no_wait=true, () => app.serve(server))
    let origin = "http://127.0.0.1:\{server.addr.port()}"
    let alice = login_headers(origin, "alice@example.test", "test")
    let bob = login_headers(origin, "bob@example.test", "test")
    let carol = login_headers(origin, "carol@example.test", "test")
    let png = b"\x89PNG\r\n\x1a\nvalid"
    let invalid_cases : Array[(String, String, Int64)] = [
      ("x.svg", "image/svg+xml", 10L),
      ("x.txt", "text/plain", 10L),
      ("", "image/png", 10L),
      ("   ", "image/png", 10L),
      ("x".repeat(256), "image/png", 10L),
      ("big.png", "image/png", 10_485_761L),
      ("zero.png", "image/png", 0L),
    ]
    for invalid in invalid_cases {
      let (name, content_type, size) = invalid
      let payload = Json::object({
        "name": name,
        "content_type": content_type,
        "size": Json::number(size.to_double()),
      })
      let (response, _) = @http.post(
        "\{origin}/api/channels/\{channel}/uploads",
        payload.stringify(),
        headers=alice,
      )
      assert_eq(response.code, 400)
    }
    let (missing, _) = @http.post(
      "\{origin}/api/channels/999999/uploads",
      Json::object({ "name": "a.png", "content_type": "image/png", "size": 4 }).stringify(),
      headers=alice,
    )
    assert_eq(missing.code, 404)
    let (guest, _) = @http.post(
      "\{origin}/api/channels/\{channel}/uploads",
      Json::object({ "name": "a.png", "content_type": "image/png", "size": 4 }).stringify(),
      headers=carol,
    )
    assert_eq(guest.code, 403)
    let too_large = create_upload_ticket(
      origin, alice, channel, "a.png", "image/png", 4,
    )
    guard too_large
      is { "id": String(too_large_id), "upload_url": String(too_large_url), .. } else {
      fail("missing upload ticket")
    }
    let (rejected_put, _) = @http.put(origin + too_large_url, b"12345", headers={
      "content-type": "image/png",
    })
    assert_eq(rejected_put.code, 413)
    assert_false(store.exists(key="attachments/\{too_large_id}"))
    let missing_file = create_upload_ticket(
      origin, alice, channel, "a.png", "image/png", 5,
    )
    guard missing_file is { "id": String(missing_file_id), .. } else {
      fail("missing upload ticket")
    }
    let before_messages : Int64 = db
      .query_one("SELECT count(*) FROM dschat_messages")
      .get(0)
    let before_tasks : Int64 = db
      .query_one(
        "SELECT count(*) FROM dschat_tasks WHERE task_name='dschat.message_created'",
      )
      .get(0)
    let (missing_file_code, _) = post_message(origin, alice, channel, {
      "content": "x",
      "attachments": [missing_file_id],
    })
    assert_eq(missing_file_code, 400)
    let other_upload = upload_image(
      origin, alice, other, "other.png", "image/png", png,
    )
    guard other_upload is { "id": String(other_id), .. } else {
      fail("missing other upload id")
    }
    let (wrong_channel_code, _) = post_message(origin, alice, channel, {
      "content": "x",
      "attachments": [other_id],
    })
    assert_eq(wrong_channel_code, 400)
    let alice_upload = upload_image(
      origin, alice, channel, "a.png", "image/png", png,
    )
    guard alice_upload is { "id": String(alice_upload_id), .. } else {
      fail("missing upload id")
    }
    let (wrong_uploader_code, _) = post_message(origin, bob, channel, {
      "content": "x",
      "attachments": [alice_upload_id],
    })
    assert_eq(wrong_uploader_code, 400)
    let (duplicate_code, _) = post_message(origin, alice, channel, {
      "content": "x",
      "attachments": [alice_upload_id, alice_upload_id],
    })
    assert_eq(duplicate_code, 400)
    let (too_many_code, _) = post_message(origin, alice, channel, {
      "content": "x",
      "attachments": ["1", "2", "3", "4", "5"],
    })
    assert_eq(too_many_code, 400)
    let (empty_code, _) = post_message(origin, alice, channel, { "content": "" })
    assert_eq(empty_code, 400)
    let (no_content_code, _) = post_message(origin, alice, channel, {})
    assert_eq(no_content_code, 400)
    let (long_code, _) = post_message(origin, alice, channel, {
      "content": "x".repeat(16001),
    })
    assert_eq(long_code, 400)
    let (guest_delete, _) = @http.request(
      "\{origin}/api/channels/\{channel}/uploads/\{alice_upload_id}",
      @http.RequestMethod::Delete,
      carol,
      "",
    )
    assert_eq(guest_delete.code, 403)
    assert_eq(
      (db.query_one("SELECT count(*) FROM dschat_messages").get(0) : Int64),
      before_messages,
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM dschat_tasks WHERE task_name='dschat.message_created'",
        )
        .get(0) : Int64),
      before_tasks,
    )
    let (bound_code, bound_body) = post_message(origin, alice, channel, {
      "content": "bound",
      "attachments": [alice_upload_id],
    })
    assert_eq(bound_code, 200)
    guard bound_body is { "id": String(bound_message_id), .. } else {
      fail("missing bound message id")
    }
    let before_rebind_messages : Int64 = db
      .query_one("SELECT count(*) FROM dschat_messages")
      .get(0)
    let before_rebind_tasks : Int64 = db
      .query_one(
        "SELECT count(*) FROM dschat_tasks WHERE task_name='dschat.message_created'",
      )
      .get(0)
    let (rebind_code, _) = post_message(origin, alice, channel, {
      "content": "again",
      "attachments": [alice_upload_id],
    })
    assert_eq(rebind_code, 400)
    assert_eq(
      (db.query_one("SELECT count(*) FROM dschat_messages").get(0) : Int64),
      before_rebind_messages,
    )
    assert_eq(
      (
        db
        .query_one(
          "SELECT count(*) FROM dschat_tasks WHERE task_name='dschat.message_created'",
        )
        .get(0) : Int64),
      before_rebind_tasks,
    )
    let (unbound, _) = @http.get(
      "\{origin}/api/channels/\{channel}/attachments/\{missing_file_id}",
      headers=alice,
    )
    assert_eq(unbound.code, 404)
    let (wrong_channel, _) = @http.get(
      "\{origin}/api/channels/\{other}/attachments/\{alice_upload_id}",
      headers=alice,
    )
    assert_eq(wrong_channel.code, 404)
    let (bound, bound_get_body) = @http.get(
      "\{origin}/api/channels/\{channel}/attachments/\{alice_upload_id}",
      headers=alice,
    )
    assert_eq(bound.code, 200)
    assert_eq(bound_get_body.binary(), png)
    assert_true(bound_message_id != "")
  })
}
