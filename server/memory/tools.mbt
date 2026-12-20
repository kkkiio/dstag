///|
/// Builds a Codemode tool that returns its structured JSON result to the model.
///
/// `name` is the callable tool name, `description` explains the tool,
/// `properties` and `required` define the JSON Schema parameters, and `execute`
/// produces the JSON value returned as both text and structured content.
fn tool(
  name : String,
  description : String,
  guidelines : Array[String],
  properties : Json,
  required : Array[String],
  execute : async (Json) -> Json,
) -> @tools.ToolDefinition {
  {
    name,
    label: name,
    description,
    prompt_guidelines: guidelines,
    parameters: {
      "type": "object",
      "properties": properties,
      "required": required,
      "additionalProperties": false,
    },
    output_schema: Some({ "type": "object" }),
    exposure: Codemode,
    execution_mode: Sequential,
    constrained_sampling: JsonSchema(strict=false),
    execute: (_, args, _) => {
      let value = execute(args)
      {
        content: [Text(value.stringify())],
        details: {},
        is_error: false,
        structured_content: Some(value),
        usage: None,
      }
    },
  }
}

///|
/// Returns the memory tools bound to one caller-authorized Channel.
///
/// `db` performs the queries and `channel_id` is the mandatory isolation
/// boundary; it is never exposed as a model-facing parameter.
/// The returned array contains `memory_search_logs`,
/// `memory_list_sessions` and `memory_read_logs`, each with prompt
/// guidelines so Codemode aggregates them into the Router's system prompt.
/// Invalid arguments fail through the tool result instead of querying another
/// Channel.
pub fn for_eval(
  db : @database.DB,
  channel_id : Int64,
  accesses? : Accesses,
) -> Array[@tools.ToolDefinition] {
  [
    tool(
      "memory_search_logs",
      "Search memory raw logs in this Channel by keyword and return the most relevant matches with short previews.",
      [
        "Search past agent sessions in this Channel when a request references earlier work or context you cannot see.",
      ],
      {
        "query": { "type": "string" },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50,
          "default": 10,
        },
      },
      ["query"],
      args => {
        guard args is { "query": String(raw_query), .. } else {
          fail("Expected query as a string")
        }
        let query = raw_query.trim()
        guard !query.is_empty() else { fail("Expected non-empty query") }
        let limit = match args {
          { "limit": Number(value, ..), .. } => {
            let value = value.to_int()
            if value < 1 {
              1
            } else if value > 50 {
              50
            } else {
              value
            }
          }
          _ => 10
        }
        let sql =
          #|SELECT id, session_key, role, pdb.snippet(content,'','',64) AS preview, created_at
          #|FROM memory_raw_logs
          #|WHERE channel_id = $1 AND content ||| $2
          #|ORDER BY pdb.score(id) DESC
          #|LIMIT $3
        let results : Array[Json] = []
        for row in db.query_all(sql, params=[channel_id, query, limit]) {
          let id : Int64 = row.get(0)
          let session_key : String = row.get(1)
          let role : String = row.get(2)
          let fragment : String? = row.get(3)
          let preview = fragment.unwrap_or("")
          if accesses is Some(batch) {
            batch.hit(id, query.to_owned(), preview)
          }
          let created_at : @time.ZonedDateTime = row.get(4)
          results.push({
            "id": id.to_string(),
            "session_key": session_key,
            "role": role,
            "preview": preview,
            "created_at": created_at.to_string(),
          })
        }
        { "results": results, "returned": results.length() }
      },
    ),
    tool(
      "memory_list_sessions",
      "List agent sessions recorded in this Channel's memory with message counts and activity bounds, most recent first.",
      [
        "List recorded sessions to pick which one to read when the request points at prior agent work.",
      ],
      {
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50,
          "default": 20,
        },
      },
      [],
      args => {
        let limit = match args {
          { "limit": Number(value, ..), .. } => {
            let value = value.to_int()
            if value < 1 {
              1
            } else if value > 50 {
              50
            } else {
              value
            }
          }
          _ => 20
        }
        let sql =
          #|SELECT session_key, count(*), min(created_at), max(created_at)
          #|FROM memory_raw_logs
          #|WHERE channel_id = $1
          #|GROUP BY session_key
          #|ORDER BY max(created_at) DESC, session_key
          #|LIMIT $2
        let sessions : Array[Json] = []
        for row in db.query_all(sql, params=[channel_id, limit]) {
          let session_key : String = row.get(0)
          let messages : Int64 = row.get(1)
          let first_seen : @time.ZonedDateTime = row.get(2)
          let last_seen : @time.ZonedDateTime = row.get(3)
          sessions.push({
            "session_key": session_key,
            "messages": messages.to_string(),
            "first_seen": first_seen.to_string(),
            "last_seen": last_seen.to_string(),
          })
        }
        { "sessions": sessions }
      },
    ),
    tool(
      "memory_read_logs",
      "Read by log id with optional before/after counts, or page by session_key with limit/offset. Only the stored text is available.",
      [
        "Use memory_read_logs by id to read a memory reference. Include nearby messages when context matters.",
      ],
      {
        "id": { "type": "string" },
        "before": { "type": "integer", "minimum": 0, "maximum": 10 },
        "after": { "type": "integer", "minimum": 0, "maximum": 10 },
        "session_key": { "type": "string" },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100,
          "default": 50,
        },
        "offset": { "type": "integer", "minimum": 0, "default": 0 },
      },
      [],
      args => {
        if args is { "id": String(raw), .. } {
          let id = @string.parse_int64(raw)
          let before = match args {
            { "before": Number(n, ..), .. } => n.to_int().clamp(min=0, max=10)
            _ => 0
          }
          let after = match args {
            { "after": Number(n, ..), .. } => n.to_int().clamp(min=0, max=10)
            _ => 0
          }
          let sql =
            #|WITH target AS (SELECT * FROM memory_raw_logs WHERE channel_id=$1 AND id=$2),
            #|context AS (
            #| SELECT * FROM target UNION ALL
            #| (SELECT l.* FROM memory_raw_logs l JOIN target t USING(channel_id,session_key)
            #| WHERE (l.created_at,l.id)<(t.created_at,t.id) ORDER BY l.created_at DESC,l.id DESC LIMIT $3)
            #| UNION ALL
            #| (SELECT l.* FROM memory_raw_logs l JOIN target t USING(channel_id,session_key)
            #| WHERE (l.created_at,l.id)>(t.created_at,t.id) ORDER BY l.created_at,l.id LIMIT $4))
            #|SELECT id,role,content,created_at,session_key FROM context ORDER BY created_at,id
          let messages : Array[Json] = []
          for row in db.query_all(sql, params=[channel_id, id, before, after]) {
            let found : Int64 = row.get(0)
            let role : String = row.get(1)
            let content : String = row.get(2)
            let at : @time.ZonedDateTime = row.get(3)
            let key : String = row.get(4)
            messages.push({
              "id": found.to_string(),
              "session_key": key,
              "role": role,
              "content": content,
              "created_at": at.to_string(),
              "possibly_truncated": role == "toolResult" &&
              content.char_length_ge(8192),
            })
          }
          if !messages.is_empty() && accesses is Some(batch) {
            batch.read(id)
          }
          return { "messages": messages }
        }
        guard args is { "session_key": String(raw_key), .. } else {
          fail("Expected session_key as a string")
        }
        let session_key = raw_key.trim()
        guard !session_key.is_empty() else {
          fail("Expected non-empty session_key")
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
          _ => 50
        }
        let offset = match args {
          { "offset": Number(value, ..), .. } => {
            let value = value.to_int()
            if value < 0 {
              0
            } else {
              value
            }
          }
          _ => 0
        }
        let sql =
          #|SELECT id, role, CASE WHEN role='toolResult' THEN left(content,2048) ELSE content END, created_at
          #|FROM memory_raw_logs
          #|WHERE channel_id = $1 AND session_key = $2
          #|ORDER BY created_at, id
          #|LIMIT $3 OFFSET $4
        let messages : Array[Json] = []
        for
          row in db.query_all(sql, params=[
            channel_id, session_key, limit, offset,
          ]) {
          let id : Int64 = row.get(0)
          let role : String = row.get(1)
          let content : String = row.get(2)
          let created_at : @time.ZonedDateTime = row.get(3)
          messages.push({
            "id": id.to_string(),
            "role": role,
            "content": content,
            "created_at": created_at.to_string(),
          })
        }
        { "messages": messages }
      },
    ),
  ]
}
