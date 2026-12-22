///|
test "repository and installation scope are mandatory" {
  let app : @github.App = @json.from_json({
    "app_id": "123",
    "private_key_file": "/keys/github.pem",
    "installations": { "personal": { "id": "456", "owner": "example" } },
  })
  let valid : @github.Grant = @json.from_json({
    "installation": "personal",
    "repositories": ["apps"],
    "permissions": { "contents": "write", "pull_requests": "write" },
  })
  ignore(@github.Access::new(app, valid))
  let invalid : Array[Json] = [
    {
      "installation": "personal",
      "repositories": [],
      "permissions": { "contents": "write" },
    },
    {
      "installation": "other",
      "repositories": ["apps"],
      "permissions": { "contents": "write" },
    },
    {
      "installation": "personal",
      "repositories": ["other/apps"],
      "permissions": { "contents": "write" },
    },
    {
      "installation": "personal",
      "repositories": ["apps"],
      "permissions": { "administration": "write" },
    },
  ]
  for grant in invalid {
    let parsed : @github.Grant = @json.from_json(grant)
    let rejected = try {
      ignore(@github.Access::new(app, parsed))
      false
    } catch {
      _ => true
    }
    assert_true(rejected)
  }
}

///|
test "installation access follows all repositories or a nonempty selection of numeric IDs" {
  let app : @github.App = @json.from_json({
    "app_id": "123",
    "private_key_file": "/keys/github.pem",
    "installations": { "personal": { "id": "456", "owner": "example" } },
  })
  ignore(app.credential("personal", None))
  ignore(app.credential("personal", Some(["123", "567"])))
  for ids in [[], ["0"], ["12x"], ["-1"], Array::make(501, "1")] {
    let rejected = try {
      ignore(app.credential("personal", Some(ids)))
      false
    } catch {
      _ => true
    }
    assert_true(rejected)
  }
}
