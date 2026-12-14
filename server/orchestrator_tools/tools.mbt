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
    { "action": "mute", "seconds": Number(seconds, ..), .. } =>
      Mute(seconds=seconds.to_int())
    _ =>
      fail(
        "Expected accept with title and acknowledgement, attach with ticket_id, ignore with reason, stop with ticket_id and a user-facing confirmation as reason, or mute with seconds",
      )
  }
}

///|
fn selected(
  batch : @orchestration.Eval,
  args : Json,
) -> @orchestration.Trigger raise {
  if args is { "trigger_id": String(value), .. } {
    let id = @string.parse_int64(value)
    for t in batch.triggers {
      if t.id == id {
        return t
      }
    }
    fail("Select a Trigger in this Eval")
  }
  guard batch.triggers is [t] else { fail("Specify trigger_id for this batch") }
  t
}

///|
/// Bind read and decision tools to a frozen Channel batch. Each action selects
/// its own Trigger, which also determines the reply destination and authority.
pub fn for_eval(
  db : @database.DB,
  queues : @jobs.Queues,
  router : @orchestration.Router,
  batch : @orchestration.Eval,
  workers : Json,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
  let commit = async fn(
    args : Json,
    choice : @orchestration.RouteAction,
  ) -> Json {
    let trigger = selected(batch, args)
    let evidence = []
    if args is { "evidence": Array(ids), .. } {
      for id in ids {
        guard id is String(value) else { fail("Expected Trigger IDs") }
        evidence.push(@string.parse_int64(value))
      }
    }
    let result = @orchestration.route(
      db,
      router,
      eval_id=batch.id,
      trigger_id=trigger.id,
      choice,
      worker_type=match args {
        { "worker_type": String(name), .. } => Some(name)
        _ => None
      },
      evidence~,
      queues=Some(queues),
    )
    {
      "decision_id": result.decision_id.to_string(),
      "ticket_id": result.ticket_id.map(id => id.to_string()),
    }
  }
  let ids : Json = { "type": "array", "items": string }
  let capabilities : Array[String] = []
  if workers is Array(names) {
    for name in names {
      match name {
        String("server_agent") =>
          capabilities.push(
            "server_agent reads live Kubernetes workload status and node resources",
          )
        String("devin_cloud") =>
          capabilities.push(
            "devin_cloud works on remote repositories in a hosted development environment",
          )
        _ => ()
      }
    }
  }
  let delegation = if capabilities.is_empty() {
    "No worker is enabled for new work."
  } else {
    "Accept delegates work with title, acknowledgement and worker_type. Available workers: " +
    capabilities.join("; ") +
    "."
  }
  let actions : Json = if capabilities.is_empty() {
    ["attach", "ignore", "stop", "mute"]
  } else {
    ["accept", "attach", "ignore", "stop", "mute"]
  }
  let properties : Json = {
    "action": { "type": "string", "enum": actions },
    "trigger_id": string,
    "evidence": ids,
    "title": string,
    "acknowledgement": string,
    "reason": string,
    "ticket_id": string,
    "seconds": { "type": "integer" },
  }
  if !capabilities.is_empty() && properties is Object(fields) {
    fields["worker_type"] = { "type": "string", "enum": workers }
  }
  [
    tool(
      "orchestrator_read",
      "Read history and open Channel Tickets for a trigger_id. linked means that Ticket follows the Thread.",
      { "trigger_id": string },
      [],
      args => {
        let event = selected(batch, args)
        let tickets =
          #|SELECT json_build_object('id',t.id::text,'title',t.title,'scope',m.scope,
          #| 'linked',EXISTS(SELECT 1 FROM thread_subscriptions s WHERE s.ticket_id=t.id AND s.thread_id=$2 AND s.dropped_at IS NULL))
          #|FROM tickets t JOIN mandates m ON m.id=t.mandate_id
          #|WHERE t.channel_id=$1 AND t.status='open' ORDER BY t.updated_at DESC LIMIT 40
        let history =
          #|SELECT json_build_object('id',t.id::text,'text',t.content_snapshot,'actor',t.actor)
          #|FROM triggers t JOIN trigger_threads tt ON tt.trigger_id=t.id
          #|WHERE tt.thread_id=$1 AND t.channel_id=$2 ORDER BY t.occurred_at DESC,t.id DESC LIMIT 32
        let open : Array[Json] = db
          .query_all(tickets, params=[router.channel_id, event.thread_id])
          .map(row => row.get(0))
        let messages : Array[Json] = db
          .query_all(history, params=[event.thread_id, router.channel_id])
          .map(row => row.get(0))
        {
          "tickets": open,
          "thread": messages,
          "trigger_id": event.id.to_string(),
          "kind": event.kind,
          "text": event.content,
        }
      },
    ),
    tool(
      "orchestrator_route",
      "Decide one trigger_id. \{delegation} Attach continues an existing ticket_id. Stop needs ticket_id and a user-facing confirmation in reason. Ignore needs reason. Mute ordinary discussion for 1-86400 seconds. Optional evidence IDs cite other events without deciding them.",
      properties,
      ["action"],
      args => commit(args, action(args)),
    ),
    tool(
      "orchestrator_reply",
      "Send a reply in the source conversation for trigger_id, including a Worker's result. Optional evidence IDs cite other events.",
      { "trigger_id": string, "text": string, "evidence": ids },
      ["text"],
      args => {
        guard args is { "text": String(text), .. } else {
          fail("Expected text")
        }
        commit(args, Reply(text~))
      },
    ),
  ]
}
