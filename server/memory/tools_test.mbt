///|
async fn with_memory_channels(
  f : async (@database.DB, Int64, Int64) -> Unit,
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
    let alpha : Int64 = db
      .query_one(
        "INSERT INTO channels(alias,name) VALUES('alpha','Alpha') RETURNING id",
      )
      .get(0)
    let beta : Int64 = db
      .query_one(
        "INSERT INTO channels(alias,name) VALUES('beta','Beta') RETURNING id",
      )
      .get(0)
    let seed =
      #|INSERT INTO memory_raw_logs(channel_id,session_key,role,content) VALUES
      #|($1,'router-1','user','登录超时了，认证服务没有响应'),
      #|($1,'router-1','assistant','登录 登录 登录 登录 认证服务超时'),
      #|($1,'router-2','assistant','The login timeout came from the auth proxy'),
      #|($1,'router-2','toolResult','npm test completed with exit code 0'),
      #|($1,'router-3','user','另一个 登录 请求也失败了'),
      #|($2,'router-b','user','登录 登录 登录 登录 禁止泄露'),
      #|($2,'router-b','assistant','beta only secret marker')
    ignore(db.execute(seed, params=[alpha, beta]))
    f(db, alpha, beta)
  })
}

///|
async fn search(tool : @tools.ToolDefinition, args : Json) -> Array[Json] {
  let result = (tool.execute)("call", args, (_, _) => ())
  assert_false(result.is_error)
  guard result.structured_content is Some(value) else {
    fail("Expected structured content")
  }
  guard value is { "results": Array(rows), .. } else {
    fail("Expected structured results")
  }
  rows
}

///|
async test "memory_search_logs searches Chinese and English within one channel" {
  with_memory_channels((db, alpha, beta) => {
    let tools = @memory.for_eval(db, alpha)
    assert_eq(tools.length(), 1)
    let tool = tools[0]
    assert_eq(tool.name, "memory_search_logs")
    assert_true(
      !(tool.parameters is { "properties": Object(fields), .. } &&
      fields.contains("channel_id")),
    )
    let zh = search(tool, { "query": "登录", "limit": 10 })
    assert_eq(zh.length(), 3)
    for row in zh {
      guard row
        is {
          "id": String(_),
          "session_key": String(key),
          "role": String(_),
          "preview": String(preview),
          "created_at": String(_),
          ..
        } else {
        fail("Expected memory log fields")
      }
      assert_true(key != "router-b")
      assert_true(preview.contains("登录"))
      assert_false(preview.contains("禁止泄露"))
    }
    let scored = db
      .query_all(
        "SELECT id, pdb.score(id) FROM memory_raw_logs WHERE channel_id=$1 AND content ||| $2 ORDER BY pdb.score(id) DESC LIMIT $3",
        params=[alpha, "登录", 10L],
      )
      .map(row => {
        let id : Int64 = row.get(0)
        let score : Double = row.get(1)
        (id.to_string(), score)
      })
    assert_true(scored[0].1 >= scored[1].1)
    assert_true(scored[1].1 >= scored[2].1)
    let actual_ids = zh.map(row => {
      guard row is { "id": String(id), .. } else { fail("Expected id") }
      id
    })
    assert_eq(actual_ids, scored.map(item => item.0))
    let en = search(tool, { "query": "timeout", "limit": 10 })
    assert_eq(en.length(), 1)
    guard en[0] is { "preview": String(preview), .. } else {
      fail("Expected preview")
    }
    assert_true(preview.contains("login timeout"))
    let secret = search(tool, { "query": "禁止泄露", "limit": 10 })
    assert_true(secret.is_empty())
    let limited = search(tool, { "query": "登录", "limit": 2 })
    assert_eq(limited.length(), 2)
    let one = search(tool, { "query": "登录", "limit": 1 })
    assert_eq(one.length(), 1)
    assert_eq(one[0], zh[0])
    let other_channel = @memory.for_eval(db, beta)[0]
    let beta_hits = search(other_channel, {
      "query": "禁止泄露",
      "limit": 10,
    })
    assert_eq(beta_hits.length(), 1)
    let beta_zh = search(other_channel, { "query": "登录", "limit": 10 })
    assert_eq(beta_zh.length(), 1)
  })
}
