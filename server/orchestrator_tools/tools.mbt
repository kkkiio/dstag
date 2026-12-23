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
fn selected(
  batch : @orchestration.Batch,
  args : Json,
) -> @orchestration.Event raise {
  if args is { "event_id": String(value), .. } {
    let id = @string.parse_int64(value)
    for event in batch.events {
      if event.id == id {
        return event
      }
    }
    fail("Select an Event in this batch")
  }
  guard batch.events is [event] else { fail("Specify event_id for this batch") }
  event
}

///|
/// Build Servant's resource readers: paged Thread history, Ticket and Event details.
pub fn resource_tools(
  db : @database.DB,
  channel : Int64,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
  [
    tool(
      "thread_read",
      "Read one page of a Thread's Event history, newest first.",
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
            "SELECT count(*)::int FROM events e WHERE e.channel_id=$2 AND e.thread_id=$1",
            params=[thread_id, channel],
          )
          .get(0)
        let page =
          #|SELECT json_build_object('id',e.id::text,'kind',e.kind,'actor',e.actor,
          #| 'time',e.occurred_at::text,'human',e.is_human,
          #| 'addressed',e.addressed IS NOT NULL,'text',e.content_snapshot)
          #|FROM events e WHERE e.channel_id=$2 AND e.thread_id=$1
          #|ORDER BY e.occurred_at DESC,e.id DESC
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
            "events": messages,
          }
        } else {
          {
            "thread_id": raw,
            "total": total,
            "offset": offset,
            "events": messages,
          }
        }
      },
    ),
    tool(
      "ticket_read",
      "Read one Ticket's title, brief, status and recent Assignments.",
      { "ticket_id": string },
      ["ticket_id"],
      args => {
        guard args is { "ticket_id": String(raw), .. } else {
          fail("Expected ticket_id")
        }
        let ticket_id = @string.parse_int64(raw)
        let card =
          #|SELECT json_build_object('ticket_id',t.id::text,'title',t.title,'brief',t.brief,
          #| 'status',t.status,'outcome',t.outcome,'end_reason',t.end_reason,
          #| 'origin_event',t.origin_event_id::text,
          #| 'assignments',COALESCE((SELECT json_agg(json_build_object('id',a.id::text,'worker',a.worker_name,'state',a.state) ORDER BY a.id DESC)
          #|   FROM (SELECT id,worker_name,state FROM assignments WHERE ticket_id=t.id ORDER BY id DESC LIMIT 5) a),'[]'::json))
          #|FROM tickets t
          #|WHERE t.id=$1 AND t.channel_id=$2
        guard db.query_opt(card, params=[ticket_id, channel]) is Some(row) else {
          fail("Unknown Ticket in this Channel")
        }
        row.get(0)
      },
    ),
    tool(
      "event_read",
      "Read one Event's full text with its Thread and Assignment details.",
      { "event_id": string },
      ["event_id"],
      args => {
        guard args is { "event_id": String(raw), .. } else {
          fail("Expected event_id")
        }
        let event_id = @string.parse_int64(raw)
        let card =
          #|SELECT json_build_object('event_id',e.id::text,'kind',e.kind,'actor',e.actor,
          #| 'time',e.occurred_at::text,'thread',e.thread_id::text,'text',e.content_snapshot,
          #| 'assignment',e.assignment_id::text,'request',e.request_event_id::text)
          #|FROM events e
          #|WHERE e.id=$1 AND e.channel_id=$2
        guard db.query_opt(card, params=[event_id, channel]) is Some(row) else {
          fail("Unknown Event in this Channel")
        }
        row.get(0)
      },
    ),
  ]
}

///|
/// Bind resource readers and direct Servant command tools to one batch.
pub fn for_batch(
  db : @database.DB,
  queues : @jobs.Queues,
  servant : @orchestration.Servant,
  batch : @orchestration.Batch,
  workers : Json,
) -> Array[@tools.ToolDefinition] {
  let string : Json = { "type": "string" }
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
  let tools = resource_tools(db, servant.channel_id)
  if !capabilities.is_empty() {
    let properties : Json = {
      "event_id": string,
      "title": string,
      "brief": string,
      "acknowledgement": string,
      "worker": { "type": "string", "enum": names_available },
    }
    tools.push(
      tool(
        "create_ticket",
        "Create a Ticket for an event_id with title, optional brief, acknowledgement and worker. Available workers: " +
        capabilities.join("; ") +
        ".",
        properties,
        ["title"],
        args => {
          guard args is { "title": String(title), .. } else {
            fail("Expected title")
          }
          let event = selected(batch, args)
          let brief : String? = match args {
            { "brief": String(text), .. } => Some(text)
            _ => None
          }
          let acknowledgement : String? = match args {
            { "acknowledgement": String(text), .. } => Some(text)
            _ => None
          }
          let worker : String? = match args {
            { "worker": String(name), .. } => Some(name)
            _ => None
          }
          let result = @orchestration.route(
            db,
            servant,
            thread_id=batch.thread_id,
            event_id=event.id,
            @orchestration.CreateTicket(title~, brief~, acknowledgement~),
            worker_name=worker,
            queues=Some(queues),
          )
          let ticket : Json = match result.ticket_id {
            Some(id) => Json::string(id.to_string())
            None => Json::null()
          }
          let assignment : Json = match result.assignment_id {
            Some(id) => Json::string(id.to_string())
            None => Json::null()
          }
          { "ticket_id": ticket, "assignment_id": assignment }
        },
      ),
    )
  }
  tools.push(
    tool(
      "attach_event",
      "Attach this Event to an existing open Ticket so its Worker continues the Ticket.",
      { "event_id": string, "ticket_id": string },
      ["ticket_id"],
      args => {
        guard args is { "ticket_id": String(raw), .. } else {
          fail("Expected ticket_id")
        }
        let event = selected(batch, args)
        let ticket_id = @string.parse_int64(raw)
        let result = @orchestration.route(
          db,
          servant,
          thread_id=batch.thread_id,
          event_id=event.id,
          @orchestration.Attach(ticket_id~),
          queues=Some(queues),
        )
        let ticket : Json = match result.ticket_id {
          Some(id) => Json::string(id.to_string())
          None => Json::null()
        }
        let assignment : Json = match result.assignment_id {
          Some(id) => Json::string(id.to_string())
          None => Json::null()
        }
        { "ticket_id": ticket, "assignment_id": assignment }
      },
    ),
  )
  tools.push(
    tool(
      "reply",
      "Send text as a reply in the Event's Thread.",
      { "event_id": string, "text": string },
      ["text"],
      args => {
        guard args is { "text": String(text), .. } else {
          fail("Expected text")
        }
        let event = selected(batch, args)
        ignore(
          @orchestration.route(
            db,
            servant,
            thread_id=batch.thread_id,
            event_id=event.id,
            @orchestration.Reply(text~),
            queues=Some(queues),
          ),
        )
        { "ok": true }
      },
    ),
  )
  tools.push(
    tool(
      "stop_ticket",
      "Stop one open Ticket at the person's request. Put the user-facing confirmation in reason.",
      { "event_id": string, "ticket_id": string, "reason": string },
      ["ticket_id", "reason"],
      args => {
        guard args is { "ticket_id": String(raw), "reason": String(reason), .. } else {
          fail("Expected ticket_id and reason")
        }
        let event = selected(batch, args)
        let ticket_id = @string.parse_int64(raw)
        ignore(
          @orchestration.route(
            db,
            servant,
            thread_id=batch.thread_id,
            event_id=event.id,
            @orchestration.Stop(ticket_id~, reason~),
            queues=Some(queues),
          ),
        )
        { "ticket_id": raw, "stopped": true }
      },
    ),
  )
  tools.push(
    tool(
      "mute_thread",
      "Stop future ordinary Event wakeups on this Thread for 1-86400 seconds.",
      { "event_id": string, "seconds": { "type": "integer" } },
      ["seconds"],
      args => {
        guard args is { "seconds": Number(seconds, ..), .. } else {
          fail("Expected seconds")
        }
        let event = selected(batch, args)
        ignore(
          @orchestration.route(
            db,
            servant,
            thread_id=batch.thread_id,
            event_id=event.id,
            @orchestration.Mute(seconds=seconds.to_int()),
            queues=Some(queues),
          ),
        )
        { "ok": true }
      },
    ),
  )
  tools
}
