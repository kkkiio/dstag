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
          #|SELECT id, session_key, role, left(content, 512) AS preview, created_at
          #|FROM memory_raw_logs
          #|WHERE channel_id = $1 AND content ||| $2
          #|ORDER BY pdb.score(id) DESC
          #|LIMIT $3
        let results : Array[Json] = []
        for row in db.query_all(sql, params=[channel_id, query, limit]) {
          let id : Int64 = row.get(0)
          let session_key : String = row.get(1)
          let role : String = row.get(2)
          let preview : String = row.get(3)
          let created_at : @time.ZonedDateTime = row.get(4)
          results.push({
            "id": id.to_string(),
            "session_key": session_key,
            "role": role,
            "preview": preview,
            "created_at": created_at.to_string(),
          })
        }
        { "results": results }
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
      "Read ordered messages from one agent session recorded in this Channel's memory. Tool-result text is truncated in this projection.",
      [
        "Read one located session end to end before drawing conclusions about what an earlier agent did.",
      ],
      {
        "session_key": { "type": "string" },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100,
          "default": 50,
        },
        "offset": { "type": "integer", "minimum": 0, "default": 0 },
      },
      ["session_key"],
      args => {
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
