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
    assert_eq(tools.map(tool => tool.name), [
      "memory_search_logs", "memory_list_sessions", "memory_read_logs",
    ])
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

///|
async fn invoke(
  tool : @tools.ToolDefinition,
  args : Json,
  key : String,
) -> Array[Json] {
  let result = (tool.execute)("call", args, (_, _) => ())
  assert_false(result.is_error)
  guard result.structured_content is Some(Object(fields)) else {
    fail("Expected structured content")
  }
  guard fields.get(key) is Some(Array(rows)) else { fail("Expected \{key}") }
  rows
}

///|
async test "memory_list_sessions and memory_read_logs stay channel-scoped and bounded" {
  with_memory_channels((db, alpha, beta) => {
    @memory.log(
      db,
      alpha,
      "router-1",
      "toolResult",
      Array::make(3000, "y").join(""),
    )
    let tools = @memory.for_eval(db, alpha)
    let list = tools[1]
    assert_eq(list.name, "memory_list_sessions")
    let sessions = invoke(list, { "limit": 10 }, "sessions")
    assert_eq(
      sessions.map(row => {
        guard row is { "session_key": String(key), .. } else {
          fail("Expected session_key")
        }
        key
      }),
      ["router-1", "router-2", "router-3"],
    )
    guard sessions[0]
      is {
        "session_key": String(_),
        "messages": String("3"),
        "first_seen": String(_),
        "last_seen": String(_),
        ..
      } else {
      fail("Expected session activity bounds")
    }
    guard invoke(list, { "limit": 2 }, "sessions").length() == 2 else {
      fail("Expected bounded session list")
    }
    let other = invoke(
      @memory.for_eval(db, beta)[1],
      { "limit": 10 },
      "sessions",
    )
    guard other
      is [{ "session_key": String("router-b"), "messages": String("2"), .. }] else {
      fail("Expected only the caller's sessions")
    }
    let read = tools[2]
    assert_eq(read.name, "memory_read_logs")
    let messages = invoke(
      read,
      { "session_key": "router-1", "limit": 50 },
      "messages",
    )
    assert_eq(
      messages.map(row => {
        guard row is { "role": String(role), .. } else { fail("Expected role") }
        role
      }),
      ["user", "assistant", "toolResult"],
    )
    guard messages[2]
      is { "role": String("toolResult"), "content": String(content), .. } else {
      fail("Expected truncated tool result")
    }
    assert_eq(content.length(), 2048)
    guard invoke(
        read,
        { "session_key": "router-1", "limit": 1, "offset": 1 },
        "messages",
      )
      is [{ "role": String("assistant"), .. }] else {
      fail("Expected offset reads")
    }
    guard invoke(read, { "session_key": "router-b" }, "messages") is [] else {
      fail("Expected no rows from another Channel")
    }
    let rejected : Bool = try {
      ignore((read.execute)("call", { "session_key": "  " }, (_, _) => ()))
      false
    } catch {
      _ => true
    }
    assert_true(rejected)
  })
}

///|
async test "Router recall follows strong reads, decays by Channel and locates long results" {
  with_memory_channels((db, alpha, beta) => {
    let sql =
      #|INSERT INTO memory_raw_logs(channel_id,session_key,role,content)
      #|VALUES ($1,'router-2','toolResult',repeat('line ',900)||'migration sentinel') RETURNING id::text
    let id : String = db.query_one(sql, params=[alpha]).get(0)
    let accesses = @memory.Accesses::new()
    let tools = @memory.for_eval(db, alpha, accesses~)
    let rows = search(tools[0], { "query": "sentinel" })
    guard rows is [{ "preview": String(fragment), .. }] else {
      fail("missing hit")
    }
    assert_true(fragment.contains("sentinel"))
    for _ in 0..<6 {
      ignore(search(tools[0], { "query": "proxy" }))
    }
    let args : Json = { "id": id, "before": 1 }
    let messages = invoke(tools[2], args, "messages")
    guard messages is [_, { "content": String(body), .. }] else {
      fail("missing context")
    }
    assert_true(body.contains("sentinel"))
    assert_eq(
      invoke(@memory.for_eval(db, beta)[2], args, "messages").length(),
      0,
    )
    db.with_transaction(tx => accesses.commit(tx, alpha))
    let ranked = () => @memory.recent(db, alpha, 2, _ => 1)
    assert_true(ranked().contains("sentinel"))
    for _ in 0..<21 {
      db.with_transaction(tx => @memory.Accesses::new().commit(tx, beta))
    }
    let fresh = @memory.Accesses::new()
    ignore(
      search(@memory.for_eval(db, alpha, accesses=fresh)[0], {
        "query": "proxy",
      }),
    )
    db.with_transaction(tx => fresh.commit(tx, alpha))
    assert_true(ranked().contains("sentinel"))
    for _ in 0..<20 {
      db.with_transaction(tx => @memory.Accesses::new().commit(tx, alpha))
    }
    db.with_transaction(tx => fresh.commit(tx, alpha))
    assert_true(ranked().contains("proxy"))
  })
}
