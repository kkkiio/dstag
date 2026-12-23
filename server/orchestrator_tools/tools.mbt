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
/// Build the Router's resource readers: paged Thread history, Ticket and
/// Trigger details, scoped to one Channel.
pub fn resource_tools(
  db : @database.DB,
  channel : Int64,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
  [
    tool(
      "thread_read",
      "Read one page of a Thread's message history, newest first.",
      {
        "thread_id": string,
        "offset": { "type": "integer" },
        "limit": { "type": "integer" },
      },
      ["thread_id"],
      args => {
        guard args is { "thread_id": String(raw), .. } else {
          fail("Expected thread_id")
        }
        let thread_id = @string.parse_int64(raw)
        let offset : Int32 = match args {
          { "offset": Number(value, ..), .. } => value.to_int()
          _ => 0
        }
        guard offset >= 0 else { fail("offset must not be negative") }
        let limit : Int32 = match args {
          { "limit": Number(value, ..), .. } => value.to_int()
          _ => 32
        }
        guard limit >= 1 && limit <= 64 else {
          fail("limit must be between 1 and 64")
        }
        guard db.query_opt(
            "SELECT s.channel_id FROM threads th JOIN sources s ON s.id=th.source_id WHERE th.id=$1",
            params=[thread_id],
          )
          is Some(row) &&
          (row.get(0) : Int64) == channel else {
          fail("Unknown Thread in this Channel")
        }
        let total : Int32 = db
          .query_one(
            "SELECT count(*)::int FROM triggers t WHERE t.channel_id=$2 AND EXISTS (SELECT 1 FROM trigger_threads tt WHERE tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary AND tt.thread_id=$1)",
            params=[thread_id, channel],
          )
          .get(0)
        let page =
          #|SELECT json_build_object('id',t.id::text,'actor',t.actor,'time',t.occurred_at::text,'text',t.content_snapshot)
          #|FROM triggers t
          #|WHERE t.channel_id=$2 AND EXISTS (SELECT 1 FROM trigger_threads tt WHERE tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary AND tt.thread_id=$1)
          #|ORDER BY t.occurred_at DESC,t.id DESC
          #|LIMIT $3::int OFFSET $4::int
        let messages : Array[Json] = db
          .query_all(page, params=[thread_id, channel, limit, offset])
          .map(row => (row.get(0) : Json))
        if offset + limit < total {
          {
            "thread_id": raw,
            "total": total,
            "offset": offset,
            "next_offset": offset + limit,
            "messages": messages,
          }
        } else {
          {
            "thread_id": raw,
            "total": total,
            "offset": offset,
            "messages": messages,
          }
        }
      },
    ),
    tool(
      "ticket_read",
      "Read one Ticket's title, scope, status, subscriptions and recent Assignments.",
      { "ticket_id": string },
      ["ticket_id"],
      args => {
        guard args is { "ticket_id": String(raw), .. } else {
          fail("Expected ticket_id")
        }
        let ticket_id = @string.parse_int64(raw)
        let card =
          #|SELECT json_build_object('ticket_id',t.id::text,'title',t.title,'scope',m.scope,
          #| 'status',t.status,'outcome',t.outcome,'end_reason',t.end_reason,
          #| 'subscriptions',COALESCE((SELECT json_agg(json_build_object('thread',s.thread_id::text,'kind',s.kind) ORDER BY s.kind,s.thread_id)
          #|   FROM thread_subscriptions s WHERE s.ticket_id=t.id AND s.dropped_at IS NULL),'[]'::json),
          #| 'assignments',COALESCE((SELECT json_agg(json_build_object('id',a.id::text,'worker',a.worker_name,'state',a.state) ORDER BY a.id DESC)
          #|   FROM (SELECT id,worker_name,state FROM assignments WHERE ticket_id=t.id ORDER BY id DESC LIMIT 5) a),'[]'::json))
          #|FROM tickets t JOIN mandates m ON m.id=t.mandate_id
          #|WHERE t.id=$1 AND t.channel_id=$2
        guard db.query_opt(card, params=[ticket_id, channel]) is Some(row) else {
          fail("Unknown Ticket in this Channel")
        }
        row.get(0)
      },
    ),
    tool(
      "trigger_read",
      "Read one Trigger's full text with its Thread, owner, handback and delivery state.",
      { "trigger_id": string },
      ["trigger_id"],
      args => {
        guard args is { "trigger_id": String(raw), .. } else {
          fail("Expected trigger_id")
        }
        let trigger_id = @string.parse_int64(raw)
        let card =
          #|SELECT json_build_object('trigger_id',t.id::text,'kind',t.kind,'actor',t.actor,
          #| 'time',t.occurred_at::text,'thread',(SELECT rt.thread_id::text FROM trigger_threads rt WHERE rt.trigger_id=coalesce(t.request_trigger_id,t.id) AND rt.is_primary LIMIT 1),'text',t.content_snapshot,
          #| 'owner',(SELECT ticket_id::text FROM trigger_dispositions o WHERE o.trigger_id=t.id AND o.owned AND o.released_at IS NULL ORDER BY o.ticket_id LIMIT 1),
          #| 'handed_back',COALESCE((SELECT json_agg(json_build_object('ticket_id',d.ticket_id::text,'reason',d.handback_reason) ORDER BY d.ticket_id)
          #|   FROM trigger_dispositions d WHERE d.trigger_id=t.id AND d.handed_back_at IS NOT NULL),'[]'::json),
          #| 'delivered_to',COALESCE((SELECT json_agg(d.ticket_id::text ORDER BY d.ticket_id)
          #|   FROM trigger_dispositions d WHERE d.trigger_id=t.id),'[]'::json))
          #|FROM triggers t LEFT JOIN trigger_threads tt ON tt.trigger_id=t.id AND tt.is_primary
          #|WHERE t.id=$1 AND t.channel_id=$2
        guard db.query_opt(card, params=[trigger_id, channel]) is Some(row) else {
          fail("Unknown Trigger in this Channel")
        }
        row.get(0)
      },
    ),
  ]
}

///|
/// Bind read and stop tools to one ownership notice.
///
/// The noticed Trigger is owned by a Ticket and is not in Eval; `router_route`
/// accepts only `stop` at a person's request.
pub fn for_notice(
  db : @database.DB,
  router : @orchestration.Router,
  notice : @orchestration.Notice,
  policy_version : String,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
  let tools = resource_tools(db, router.channel_id)
  tools.push(
    tool(
      "router_route",
      "An owned human follow-up belongs to Ticket \{notice.ticket_id}. Accept, attach, ignore and mute are refused. Only stop at the person's request is allowed; stop needs a user-facing confirmation in reason.",
      {
        "action": {
          "type": "string",
          "enum": ["accept", "attach", "ignore", "stop", "mute"],
        },
        "trigger_id": string,
        "ticket_id": string,
        "reason": string,
      },
      ["action", "reason"],
      args => {
        guard args is { "action": String(choice), "reason": String(reason), .. } else {
          fail("Expected action and reason")
        }
        if choice != "stop" {
          return {
            "decision_id": Json::null(),
            "ticket_id": Json::null(),
            "stopped": false,
            "allowed_actions": ["stop"],
            "message": "This owned follow-up can only be stopped at the person's request",
          }
        }
        match args {
          { "ticket_id": String(raw), .. } => {
            guard @string.parse_int64(raw) == notice.ticket_id else {
              fail("Only the owning Ticket \{notice.ticket_id} can be stopped")
            }
          }
          _ => ()
        }
        let result = @orchestration.stop_owned(
          db,
          router,
          policy_version~,
          notice_id=notice.id,
          reason~,
        )
        let ticket : Json = match result.ticket_id {
          Some(id) => Json::string(id.to_string())
          None => Json::null()
        }
        {
          "decision_id": result.decision_id.to_string(),
          "ticket_id": ticket,
          "stopped": true,
        }
      },
    ),
  )
  tools
}

///|
/// Bind read and decision tools to a frozen Thread batch. Each action selects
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
      worker_name=match args {
        { "worker": String(name), .. } => Some(name)
        _ => None
      },
      evidence~,
      queues=Some(queues),
    )
    let ticket : Json = match result.ticket_id {
      Some(id) => Json::string(id.to_string())
      None => Json::null()
    }
    { "decision_id": result.decision_id.to_string(), "ticket_id": ticket }
  }
  let ids : Json = { "type": "array", "items": string }
  let capabilities : Array[String] = []
  let names_available : Array[String] = []
  if workers is Object(descriptions) {
    for name, description in descriptions {
      if description is String(text) {
        names_available.push(name)
        capabilities.push(name + " — " + text)
      }
    }
  }
  let delegation = if capabilities.is_empty() {
    "No worker is enabled for new work."
  } else {
    "Accept delegates work with title, acknowledgement and worker. Available workers: " +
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
    fields["worker"] = { "type": "string", "enum": names_available }
  }
  let tools = resource_tools(db, router.channel_id)
  tools.push(
    tool(
      "router_route",
      "Decide one trigger_id. \{delegation} Attach continues an existing ticket_id and is refused when that Ticket handed this Trigger back. Stop needs ticket_id and a user-facing confirmation in reason. Ignore needs reason. Mute ordinary discussion for 1-86400 seconds. Optional evidence IDs cite other events without deciding them. Owned follow-ups may only be stopped.",
      properties,
      ["action"],
      args => commit(args, action(args)),
    ),
  )
  tools.push(
    tool(
      "router_reply",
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
  )
  tools
}

///|
fn direct_tool(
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
    exposure: Direct,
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
/// Binds Worker read and handback tools to one Assignment.
///
/// `worker_read` returns bounded Input history with provenance and ownership state.
/// `worker_handback` releases one owned human follow-up with a required reason.
/// `queues` wakes Router assessment when no Ticket still owns the released Trigger.
pub fn for_worker(
  db : @database.DB,
  queues : @jobs.Queues?,
  assignment_id : Int64,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
  let integer : Json = { "type": "integer" }
  [
    direct_tool(
      "worker_read",
      "Read this Ticket's bounded Input history, provenance and read state. Long text is represented by a preview and a ref pointer.",
      { "input_id": string, "before": string, "limit": integer },
      [],
      args => {
        let ticket : Int64 = match
          db.query_opt("SELECT ticket_id FROM assignments WHERE id=$1", params=[
            assignment_id,
          ]) {
          Some(row) => row.get(0)
          None => fail("Unknown Assignment")
        }
        let input_id : Int64? = match args {
          { "input_id": String(value), .. } => Some(@string.parse_int64(value))
          _ => None
        }
        let limit : Int32 = match args {
          { "limit": Number(value, ..), .. } => {
            let n = value.to_int()
            if n < 1 || n > 50 {
              fail("limit must be 1-50")
            }
            n
          }
          _ => 20
        }
        let before : Int64? = match args {
          { "before": String(value), .. } => Some(@string.parse_int64(value))
          _ => None
        }
        let read_query =
          #|SELECT json_build_object(
          #| 'id',i.id::text,'kind',i.kind,
          #| 'owned',COALESCE(d.owned AND d.released_at IS NULL,false),
          #| 'context',i.is_context,
          #| 'human',i.is_human,
          #| 'state',CASE WHEN i.failed_at IS NOT NULL THEN 'failed' WHEN i.acted_at IS NOT NULL THEN 'acted' WHEN i.read_at IS NOT NULL THEN 'read' WHEN i.claimed_at IS NOT NULL THEN 'claimed' ELSE 'queued' END,
          #| 'trigger_id',i.trigger_id::text,
          #| 'thread_id',tt.thread_id::text,
          #| 'thread_key',th.external_key,
          #| 'actor',tr.actor,
          #| 'ref','input:'||i.id,
          #| 'truncated',length(COALESCE(tr.content_snapshot,i.note,i.payload::text))>400,
          #| 'preview',left(COALESCE(tr.content_snapshot,i.note,i.payload::text),400),
          #| 'read_at',i.read_at,'acted_at',i.acted_at,'outcome',i.outcome)
          #|FROM inputs i
          #|LEFT JOIN triggers tr ON tr.id=i.trigger_id
          #|LEFT JOIN trigger_dispositions d ON d.input_id=i.id AND d.ticket_id=i.ticket_id
          #|LEFT JOIN trigger_threads tt ON tt.trigger_id=i.trigger_id AND tt.is_primary
          #|LEFT JOIN threads th ON th.id=tt.thread_id
          #|WHERE i.ticket_id=$1 AND ($2::bigint IS NULL OR i.id=$2)
          #|AND ($4::bigint IS NULL OR i.id<$4)
          #|ORDER BY i.id DESC LIMIT $3
        let rows = db.query_all(read_query, params=[
          ticket, input_id, limit, before,
        ])
        if input_id is Some(_) && rows.is_empty() {
          fail("Unknown Input for this Ticket")
        }
        {
          "ticket_id": ticket.to_string(),
          "inputs": rows.map(row => (row.get(0) : Json)),
        }
      },
    ),
    direct_tool(
      "worker_handback",
      "Hand back a human follow-up owned by this Ticket when it is out of scope or belongs to another Ticket. Provide a one-sentence reason. A message can be handed back only once; repeated calls return the original result.",
      { "input_id": string, "reason": string },
      ["input_id", "reason"],
      args => {
        guard args is { "input_id": String(raw), "reason": String(reason), .. } else {
          fail("Expected input_id and reason")
        }
        let input_id = @string.parse_int64(raw)
        let result : @orchestration.HandbackResult? = Some(
          @orchestration.handback(
            db,
            assignment_id~,
            input_id~,
            reason~,
            queues~,
          ),
        ) catch {
          @orchestration.InvalidInput(message) =>
            return {
              "input_id": raw,
              "ticket_id": Json::null(),
              "trigger_id": Json::null(),
              "released": false,
              "already": false,
              "eval_queued": false,
              "remaining_owners": 0,
              "message": message,
            }
          err => raise err
        }
        guard result is Some(result) else { fail("Missing handback result") }
        let message = if result.already {
          "Already handed back"
        } else if result.eval_queued {
          "Handed back; queued for Router assessment"
        } else {
          "Handed back; another Ticket still owns this message"
        }
        {
          "input_id": result.input_id.to_string(),
          "ticket_id": result.ticket_id.to_string(),
          "trigger_id": result.trigger_id.to_string(),
          "released": true,
          "already": result.already,
          "eval_queued": result.eval_queued,
          "remaining_owners": result.remaining_owners,
          "message": message,
        }
      },
    ),
  ]
}
