///|
test "reject invalid private key" {
  try jwt("123", b"invalid", 1000) catch {
    _ => ()
  } noraise {
    _ => fail("Expected signing failure")
  }
}

///|
fn example_access() -> Access raise {
  let app : App = @json.from_json({
    "app_id": "123",
    "private_key_file": "/keys/github.pem",
    "installations": { "personal": { "id": "456", "owner": "example" } },
  })
  let grant : Grant = @json.from_json({
    "installation": "personal",
    "repositories": ["apps"],
    "permissions": { "contents": "write", "pull_requests": "write" },
  })
  Access::new(app, grant)
}

///|
test "repository and installation scope are mandatory" {
  let access = example_access()
  for
    grant in [
      { ..access.grant, repositories: [], },
      { ..access.grant, installation: "other", },
      { ..access.grant, repositories: ["other/apps"], },
      { ..access.grant, permissions: { "administration": "write" }, },
    ] {
    try Access::new(access.app, grant) catch {
      _ => ()
    } noraise {
      _ => fail("Unexpected GitHub grant")
    }
  }
}

///|
async test "reuse only unexpired tokens within a worker grant" {
  let access = example_access()
  let mut calls = 0
  let issue = async fn() -> String {
    calls += 1
    @async.sleep(1)
    "short-lived-" + calls.to_string()
  }
  @async.with_task_group() <| group => {
    for _ in 0..<3 {
      group.spawn_bg(() => {
        assert_eq(access.source.cached_token(issue), "short-lived-1")
      })
    }
  }
  access.source.cached = Some(("expired", seconds()))
  assert_eq(access.source.cached_token(issue), "short-lived-2")
  assert_eq(example_access().source.cached_token(issue), "short-lived-3")
}

///|
test "installation access follows all repositories or a nonempty selection of numeric IDs" {
  let app = example_access().app
  assert_eq(app.credential("personal", None).body, Json::empty_object())
  assert_eq(app.credential("personal", Some(["123", "567"])).body, {
    "repository_ids": [123, 567],
  })
  for ids in [[], ["0"], ["12x"], ["-1"], Array::make(501, "1")] {
    try app.credential("personal", Some(ids)) catch {
      _ => ()
    } noraise {
      _ => fail("expected an invalid repository scope")
    }
  }
}
