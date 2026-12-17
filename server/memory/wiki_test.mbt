///|
async fn call(tool : @tools.ToolDefinition, args : Json) -> Json {
  let result = (tool.execute)("call", args, (_, _) => ())
  assert_false(result.is_error)
  guard result.structured_content is Some(value) else {
    fail("Expected structured content")
  }
  value
}

///|
async fn rejected(tool : @tools.ToolDefinition, args : Json) -> String {
  try {
    ignore((tool.execute)("call", args, (_, _) => ()))
    fail("expected a rejection")
  } catch {
    e => "\{e}"
  }
}

///|
fn by_name(
  tools : Array[@tools.ToolDefinition],
  name : String,
) -> @tools.ToolDefinition raise {
  for tool in tools {
    if tool.name == name {
      return tool
    }
  }
  fail("missing tool \{name}")
}

///|
async test "wiki tools maintain a Channel-scoped index within limits" {
  with_memory_channels((db, alpha, beta) => {
    let tools = @memory.wiki_for_eval(db, alpha)
    let write = by_name(tools, "wiki_write")
    let edit = by_name(tools, "wiki_edit")
    let remove = by_name(tools, "wiki_remove")
    let read = by_name(tools, "wiki_read")
    let list = by_name(tools, "wiki_list")
    let grep = by_name(tools, "wiki_grep")
    guard call(write, {
        "name": "redirect.md",
        "content": "# Redirect\nThe redirect lives in web/src/router.ts.\nProgress: 50% done.",
      })
      is {
        "written": String("redirect.md"),
        "usage": { "files": String("1"), .. },
        ..
      } else {
      fail("Expected written usage")
    }
    guard call(read, { "name": "redirect.md" })
      is { "name": String("redirect.md"), "content": String(content), .. } else {
      fail("Expected the file content")
    }
    assert_true(content.contains("web/src/router.ts"))
    guard call(edit, {
        "name": "redirect.md",
        "content": "# Redirect\nMoved to server routes.",
      })
      is { "edited": String("redirect.md"), "usage": { .. }, .. } else {
      fail("Expected edited usage")
    }
    guard call(read, { "name": "redirect.md" })
      is {
        "name": String(_),
        "content": String("# Redirect\nMoved to server routes."),
        ..
      } else {
      fail("Expected the replaced content")
    }
    ignore(call(write, { "name": "shell.md", "content": "Use just dev." }))
    guard call(list, {})
      is {
        "files": [
          {
            "name": String("redirect.md"),
            "chars": String("34"),
            "lines": String("2"),
            "updated_at": String(_),
            ..
          },
          {
            "name": String("shell.md"),
            "chars": String("13"),
            "lines": String("1"),
            "updated_at": String(_),
            ..
          },
        ],
        ..
      } else {
      fail("Expected the ordered file list")
    }
    guard call(grep, { "pattern": "Redirect" })
      is {
        "matches": [
          {
            "file": String("redirect.md"),
            "line_number": String("1"),
            "text": String("# Redirect"),
            ..
          },
        ],
        ..
      } else {
      fail("Expected a grep match")
    }
    guard call(grep, { "pattern": "50% done" }) is { "matches": [], .. } else {
      fail("Expected the edited content to be gone")
    }
    ignore(
      call(write, {
        "name": "escape.md",
        "content": "Progress is 50%_done and 100% sure",
      }),
    )
    guard call(grep, { "pattern": "50%_done" })
      is {
        "matches": [
          {
            "file": String("escape.md"),
            "line_number": String("1"),
            "text": String(_),
            ..
          },
        ],
        ..
      } else {
      fail("Expected grep to treat the pattern literally")
    }
    guard call(grep, { "pattern": "Redirect", "name": "shell.md" })
      is { "matches": [], .. } else {
      fail("Expected the name filter to hold")
    }
    ignore(
      call(write, { "name": "ports.md", "content": "port 80 active\nport 8080" }),
    )
    guard call(grep, { "pattern": "port 80 " })
      is {
        "matches": [
          {
            "file": String("ports.md"),
            "line_number": String("1"),
            "text": String("port 80 active"),
            ..
          },
        ],
        ..
      } else {
      fail("Expected literal trailing whitespace in the pattern")
    }
    assert_true(
      rejected(edit, { "name": "missing.md", "content": "x" }).contains(
        "Unknown wiki file",
      ),
    )
    assert_true(
      rejected(remove, { "name": "missing.md" }).contains("Unknown wiki file"),
    )
    ignore(call(remove, { "name": "shell.md" }))
    guard call(list, {})
      is {
        "files": [
          { "name": String("escape.md"), .. },
          { "name": String("ports.md"), .. },
          { "name": String("redirect.md"), .. },
        ],
        ..
      } else {
      fail("Expected the removed file to be gone")
    }
    let beta_tools = @memory.wiki_for_eval(db, beta)
    guard call(by_name(beta_tools, "wiki_list"), {}) is { "files": [], .. } else {
      fail("Expected an empty list in another Channel")
    }
    assert_true(
      rejected(by_name(beta_tools, "wiki_read"), { "name": "redirect.md" }).contains(
        "Unknown wiki file",
      ),
    )
  })
}

///|
async test "wiki limits reject oversized files and full indexes" {
  with_memory_channels((db, alpha, _beta) => {
    let tools = @memory.wiki_for_eval(db, alpha)
    let write = by_name(tools, "wiki_write")
    let remove = by_name(tools, "wiki_remove")
    let long = Array::make(301, "line").join("\n")
    assert_true(
      rejected(write, { "name": "tall.md", "content": long }).contains(
        "at most 300 lines",
      ),
    )
    let wide = Array::make(16_385, "x").join("")
    assert_true(
      rejected(write, { "name": "wide.md", "content": wide }).contains(
        "at most 16384 characters",
      ),
    )
    for i in 0..<10 {
      ignore(call(write, { "name": "filler-\{i}.md", "content": "f" }))
    }
    assert_true(
      rejected(write, { "name": "eleventh.md", "content": "x" }).contains(
        "at most 10 files",
      ),
    )
    for i in 1..<10 {
      ignore(call(remove, { "name": "filler-\{i}.md" }))
    }
    let heavy = Array::make(16_000, "y").join("")
    for i in 0..<4 {
      ignore(call(write, { "name": "heavy-\{i}.md", "content": heavy }))
    }
    assert_true(
      rejected(write, {
        "name": "over-total.md",
        "content": Array::make(2_000, "z").join(""),
      }).contains("at most 65536 characters"),
    )
    guard call(by_name(tools, "wiki_edit"), {
        "name": "heavy-3.md",
        "content": Array::make(4_000, "w").join(""),
      })
      is {
        "edited": String("heavy-3.md"),
        "usage": { "files": String("5"), .. },
        ..
      } else {
      fail("Expected replacing to bypass the total")
    }
  })
}
