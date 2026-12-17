///|
/// Builds a Codemode tool that returns its structured JSON result to the model.
///
/// `name` is the callable tool name, `description` explains the tool,
/// `properties` and `required` define the JSON Schema parameters, and `execute`
/// produces the JSON value returned as both text and structured content.
fn tool(
  name : String,
  description : String,
  properties : Json,
  required : Array[String],
  execute : async (Json) -> Json,
) -> @tools.ToolDefinition {
  {
    name,
    label: name,
    description,
    prompt_guidelines: [],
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
/// The returned array currently contains only `memory_search_logs`.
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
  ]
}
