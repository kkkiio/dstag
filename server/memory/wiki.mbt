///|
/// Per-Channel wiki index limits: at most 10 files, each at most 300
/// lines and 16384 characters, totalling at most 65536 characters.
let wiki_file_limit : Int32 = 10

///|
let wiki_line_limit : Int32 = 300

///|
let wiki_file_chars : Int32 = 16_384

///|
let wiki_total_chars : Int64 = 65_536

///|
fn count_lines(content : String) -> Int32 {
  let mut newlines = 0
  let mut ends_newline = false
  for ch in content {
    if ch == '\n' {
      newlines += 1
      ends_newline = true
    } else {
      ends_newline = false
    }
  }
  if ends_newline {
    newlines
  } else {
    newlines + 1
  }
}

///|
async fn wiki_usage(tx : @database.Transaction, channel_id : Int64) -> Json {
  let row = tx.query_one(
    "SELECT count(*), COALESCE(sum(char_length(content)),0) FROM memory_wiki_files WHERE channel_id=$1",
    params=[channel_id],
  )
  {
    "files": (row.get(0) : Int64).to_string(),
    "chars": (row.get(1) : Int64).to_string(),
  }
}

///|
/// Insert or replace one wiki file, enforcing the Channel limits inside a
/// transaction. `replace_only` fails for unknown names.
async fn store_wiki(
  db : @database.DB,
  channel_id : Int64,
  name : String,
  content : String,
  replace_only : Bool,
) -> Json {
  let trimmed = name.trim()
  guard !trimmed.is_empty() else { fail("Expected a non-empty wiki file name") }
  guard trimmed.char_length() <= 255 else {
    fail("Expected a wiki file name of at most 255 characters")
  }
  guard !content.is_empty() else { fail("Expected non-empty wiki content") }
  let lines = count_lines(content)
  guard lines <= wiki_line_limit else {
    fail(
      "Wiki limit: each file is at most \{wiki_line_limit} lines, got \{lines}",
    )
  }
  let chars = content.char_length()
  guard chars <= wiki_file_chars else {
    fail(
      "Wiki limit: each file is at most \{wiki_file_chars} characters, got \{chars}",
    )
  }
  db.with_transaction(tx => {
    let others = tx.query_one(
      "SELECT count(*), COALESCE(sum(char_length(content)),0) FROM memory_wiki_files WHERE channel_id=$1 AND name <> $2",
      params=[channel_id, trimmed],
    )
    guard (others.get(0) : Int64).to_int() < wiki_file_limit else {
      fail(
        "Wiki limit: at most \{wiki_file_limit} files in one Channel, currently \{(others.get(0) : Int64)}",
      )
    }
    guard (others.get(1) : Int64) + chars.to_int64() <= wiki_total_chars else {
      fail(
        "Wiki limit: one Channel holds at most \{wiki_total_chars.to_string()} characters, currently \{(others.get(1) : Int64)}",
      )
    }
    if replace_only {
      guard tx.query_opt(
          "SELECT 1 FROM memory_wiki_files WHERE channel_id=$1 AND name=$2",
          params=[channel_id, trimmed],
        )
        is Some(_) else {
        fail("Unknown wiki file \{trimmed}")
      }
    }
    let upsert =
      #|INSERT INTO memory_wiki_files(channel_id,name,content)
      #|VALUES ($1,$2,$3)
      #|ON CONFLICT (channel_id,name)
      #|DO UPDATE SET content=EXCLUDED.content, updated_at=NOW()
    ignore(tx.execute(upsert, params=[channel_id, trimmed, content]))
    let usage = wiki_usage(tx, channel_id)
    if replace_only {
      { "edited": trimmed, "usage": usage }
    } else {
      { "written": trimmed, "usage": usage }
    }
  })
}

///|
/// Returns the wiki index tools bound to one caller-authorized Channel.
///
/// `db` performs the queries and `channel_id` is the mandatory isolation
/// boundary; it is never exposed as a model-facing parameter. The six
/// tools list, read, grep, write, edit and remove index files. Writes
/// enforce the limits of one Channel: at most 10 files, 300 lines and
/// 16384 characters per file, 65536 characters in total. The Router
/// maintains the index itself; humans request changes through Chat.
pub fn wiki_for_eval(
  db : @database.DB,
  channel_id : Int64,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
  [
    tool(
      "wiki_list",
      "List this Channel's wiki index files with sizes and update times.",
      ["List the Channel's wiki index files before reading or updating them."],
      {},
      [],
      _ => {
        let sql =
          #|SELECT name, char_length(content), array_length(string_to_array(content, chr(10)), 1), updated_at
          #|FROM memory_wiki_files
          #|WHERE channel_id = $1
          #|ORDER BY name
        let files : Array[Json] = []
        for row in db.query_all(sql, params=[channel_id]) {
          let name : String = row.get(0)
          let chars : Int64 = row.get(1)
          let lines : Int64? = row.get(2)
          let updated_at : @time.ZonedDateTime = row.get(3)
          files.push({
            "name": name,
            "chars": chars.to_string(),
            "lines": lines.map(fn(value) { value.to_string() }).unwrap_or("1"),
            "updated_at": updated_at.to_string(),
          })
        }
        { "files": files }
      },
    ),
    tool(
      "wiki_read",
      "Read one wiki index file of this Channel completely.",
      ["Read a wiki file completely before editing it."],
      { "name": string },
      ["name"],
      args => {
        guard args is { "name": String(raw_name), .. } else {
          fail("Expected name as a string")
        }
        let name = raw_name.trim()
        guard !name.is_empty() else { fail("Expected a non-empty name") }
        let sql =
          #|SELECT content FROM memory_wiki_files
          #|WHERE channel_id = $1 AND name = $2
        guard db.query_opt(sql, params=[channel_id, name]) is Some(row) else {
          fail("Unknown wiki file \{name}")
        }
        let content : String = row.get(0)
        { "name": name, "content": content }
      },
    ),
    tool(
      "wiki_grep",
      "Grep this Channel's wiki index files for a literal text and return the matching lines.",
      [
        "Grep the wiki index to find which file covers a topic before reading whole files.",
      ],
      {
        "pattern": string,
        "name": {
          "type": "string",
          "description": "Restrict the search to one file; omit to search all files.",
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100,
          "default": 20,
        },
      },
      ["pattern"],
      args => {
        guard args is { "pattern": String(raw_pattern), .. } else {
          fail("Expected pattern as a string")
        }
        let pattern = raw_pattern
        guard !pattern.trim().is_empty() else {
          fail("Expected a non-empty pattern")
        }
        let name : String? = match args {
          { "name": String(value), .. } => {
            let trimmed = value.trim().to_owned()
            if trimmed.is_empty() {
              None
            } else {
              Some(trimmed)
            }
          }
          _ => None
        }
        let limit = match args {
          { "limit": Number(value, ..), .. } => {
            let value = value.to_int()
            if value < 1 {
              1
            } else if value > 100 {
              100
            } else {
              value
            }
          }
          _ => 20
        }
        let sql =
          #|SELECT w.name, t.n, t.line
          #|FROM memory_wiki_files w
          #|CROSS JOIN LATERAL unnest(string_to_array(w.content, chr(10))) WITH ORDINALITY AS t(line, n)
          #|WHERE w.channel_id = $1
          #|  AND ($2::text IS NULL OR w.name = $2)
          #|  AND t.line ILIKE '%' || replace(replace(replace($3, '\', '\\'), '%', '\%'), '_', '\_') || '%' ESCAPE '\'
          #|ORDER BY w.name, t.n
          #|LIMIT $4
        let matches : Array[Json] = []
        for row in db.query_all(sql, params=[channel_id, name, pattern, limit]) {
          let file : String = row.get(0)
          let line_number : Int64 = row.get(1)
          let line : String = row.get(2)
          matches.push({
            "file": file,
            "line_number": line_number.to_string(),
            "text": line,
          })
        }
        { "matches": matches }
      },
    ),
    tool(
      "wiki_write",
      "Create or replace one wiki index file of this Channel with whole-file content.",
      [
        "You maintain this Channel's wiki index: distill durable facts the Channel relies on — setups, decisions, recurring procedures — into small files.",
        "Write whole-file content, at most \{wiki_line_limit} lines each; prefer rewriting a file over appending to it.",
        "People request corrections through Chat; apply them as the Router, not as a human-edited wiki.",
      ],
      { "name": string, "content": string },
      ["name", "content"],
      args => {
        guard args is { "name": String(name), "content": String(content), .. } else {
          fail("Expected name and content as strings")
        }
        store_wiki(db, channel_id, name, content, false)
      },
    ),
    tool(
      "wiki_edit",
      "Replace one existing wiki index file's whole content.",
      [
        "Edit rewrites the whole file: read it first, then send the complete new content.",
      ],
      { "name": string, "content": string },
      ["name", "content"],
      args => {
        guard args is { "name": String(name), "content": String(content), .. } else {
          fail("Expected name and content as strings")
        }
        store_wiki(db, channel_id, name, content, true)
      },
    ),
    tool(
      "wiki_remove",
      "Remove one wiki index file of this Channel.",
      [
        "Remove wiki files that are obsolete or wrong; the index stays small on purpose.",
      ],
      { "name": string },
      ["name"],
      args => {
        guard args is { "name": String(raw_name), .. } else {
          fail("Expected name as a string")
        }
        let name = raw_name.trim()
        guard !name.is_empty() else { fail("Expected a non-empty name") }
        let usage = db.with_transaction(tx => {
          let removed =
            #|DELETE FROM memory_wiki_files
            #|WHERE channel_id = $1 AND name = $2
          guard tx.execute(removed, params=[channel_id, name]).rows_affected
            is Some(1) else {
            fail("Unknown wiki file \{name}")
          }
          wiki_usage(tx, channel_id)
        })
        { "removed": name, "usage": usage }
      },
    ),
  ]
}

///|
/// Returns the Channel's wiki index files for the read-only Web projection:
/// name, whole content, line count and last update, ordered by name.
pub async fn wiki_files(
  db : &@database.GenericClient,
  channel_id : Int64,
) -> Array[Json] {
  let sql =
    #|SELECT json_build_object('name',name,'content',content,
    #| 'lines',array_length(string_to_array(content, chr(10)), 1),'updated',updated_at)
    #|FROM memory_wiki_files
    #|WHERE channel_id = $1
    #|ORDER BY name
  db.query_all(sql, params=[channel_id]).map(row => row.get(0))
}
