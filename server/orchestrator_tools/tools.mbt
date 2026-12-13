///|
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
fn action(args : Json) -> @orchestration.RouteAction raise {
  match args {
    {
      "action": "accept",
      "title": String(title),
      "acknowledgement": String(text),
      ..
    } => Accept(title~, acknowledgement=Some(text))
    { "action": "ignore", "reason": String(reason), .. } => Ignore(reason~)
    { "action": "attach", "ticket_id": String(id), .. } =>
      Attach(ticket_id=@string.parse_int64(id))
    { "action": "stop", "ticket_id": String(id), "reason": String(reason), .. } =>
      Stop(ticket_id=@string.parse_int64(id), reason~)
    _ =>
      fail(
        "Expected accept with title and acknowledgement, attach with ticket_id, ignore with reason, or stop with ticket_id and reason",
      )
  }
}

///|
/// Bind routing capabilities to a single live Eval and its Channel.
/// A routing decision or direct answer consumes that Eval atomically.
pub fn for_eval(
  db : @database.DB,
  queues : @jobs.Queues,
  router : @orchestration.Router,
  batch : @orchestration.Eval,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
  let commit = async fn(choice : @orchestration.RouteAction) -> Json {
    let result = @orchestration.route(
      db,
      router,
      eval_id=batch.id,
      choice,
      queues=Some(queues),
    )
    {
      "decision_id": result.decision_id.to_string(),
      "ticket_id": result.ticket_id.map(id => id.to_string()),
    }
  }
  [
    tool(
      "orchestrator_read",
      "Read recent messages on this Thread and open Tickets in this Channel.",
      {},
      [],
      _ => {
        let tickets =
          #|SELECT json_build_object('id',id::text,'title',title) FROM tickets
          #|WHERE channel_id=$1 AND status='open' ORDER BY updated_at DESC LIMIT 40
        let history =
          #|SELECT json_build_object('id',t.id::text,'text',t.content_snapshot,'actor',t.actor)
          #|FROM triggers t JOIN trigger_threads tt ON tt.trigger_id=t.id
          #|WHERE tt.thread_id=$1 ORDER BY t.occurred_at DESC,t.id DESC LIMIT 32
        let open : Array[Json] = db
          .query_all(tickets, params=[router.channel_id])
          .map(row => row.get(0))
        let messages : Array[Json] = db
          .query_all(history, params=[batch.thread_id])
          .map(row => row.get(0))
        { "tickets": open, "thread": messages }
      },
    ),
    tool(
      "orchestrator_route",
      "Record one decision. Accept requires a title and a short user-facing acknowledgement. Attach or stop requires ticket_id. Ignore or stop requires reason.",
      {
        "action": {
          "type": "string",
          "enum": ["accept", "attach", "ignore", "stop"],
        },
        "title": string,
        "acknowledgement": string,
        "reason": string,
        "ticket_id": string,
      },
      ["action"],
      args => commit(action(args)),
    ),
    tool(
      "orchestrator_reply",
      "Answer a direct question in the current thread and close this Eval without creating work.",
      { "text": string },
      ["text"],
      args => {
        guard args is { "text": String(text), .. } else {
          fail("Expected text")
        }
        commit(Reply(text~))
      },
    ),
  ]
}
