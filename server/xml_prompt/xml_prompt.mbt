///|
/// One attribute in a pseudo-XML prompt element.
pub struct XmlAttr {
  name : String
  value : String
}

///|
/// Creates an attribute for `element` or `text_element`.
///
/// Attribute values are inserted as prompt text and are not XML-escaped.
/// Use attributes only for simple internal values such as IDs, enums, booleans,
/// and timestamps.
pub fn attr(name : String, value : String) -> XmlAttr {
  { name, value, }
}

///|
fn padding(depth : Int32) -> String {
  let mut result = ""
  for _ in 0..<(depth * 2) {
    result += " "
  }
  result
}

///|
fn indent_block(block : String, depth : Int32) -> String {
  let lines : Array[String] = block
    .split("\n")
    .map(line => padding(depth) + line.to_owned())
    .collect()
  lines.join("\n")
}

///|
fn open_tag(name : String, attrs : Array[XmlAttr]) -> String {
  let mut result = "<" + name
  for item in attrs {
    result += " " + item.name + "=\"" + item.value + "\""
  }
  result + ">"
}

///|
/// Renders a pseudo-XML element containing already rendered child elements.
///
/// The result is model-oriented prompt text, not strict XML. Child blocks are
/// indented by two spaces per nesting level. Empty children render as an empty
/// element with explicit opening and closing tags.
pub fn element(
  name : String,
  attrs~ : Array[XmlAttr] = [],
  children~ : Array[String] = [],
) -> String {
  let open = open_tag(name, attrs)
  if children.is_empty() {
    return open + "</" + name + ">"
  }
  let body = children.map(child => indent_block(child, 1)).join("\n")
  open + "\n" + body + "\n</" + name + ">"
}

///|
/// Renders natural-language text in a pseudo-XML element.
///
/// Single-line text stays inline. Multi-line text is placed on separate lines
/// with presentational indentation. The text is not XML-escaped because this
/// format is a model-readable delimiter convention rather than strict XML.
pub fn text_element(
  name : String,
  value : String,
  attrs~ : Array[XmlAttr] = [],
) -> String {
  let open = open_tag(name, attrs)
  if value.contains("\n") {
    return open + "\n" + indent_block(value, 1) + "\n</" + name + ">"
  }
  open + value + "</" + name + ">"
}

///|
fn scalar(value : Json) -> String {
  match value {
    String(text) => text
    _ => value.stringify()
  }
}

///|
fn optional_attr(
  attrs : Array[XmlAttr],
  fields : Map[String, Json],
  key : String,
  name : String,
) -> Unit {
  if fields.get(key) is Some(value) && !(value is Null) {
    attrs.push(attr(name, scalar(value)))
  }
}

///|
fn input_element(input : Json) -> String {
  guard input is Object(fields) else {
    return element("input", children=[
      text_element("input_text", input.stringify()),
    ])
  }
  let attrs : Array[XmlAttr] = []
  optional_attr(attrs, fields, "id", "id")
  optional_attr(attrs, fields, "kind", "kind")
  optional_attr(attrs, fields, "context", "context")
  optional_attr(attrs, fields, "owned", "owned")
  optional_attr(attrs, fields, "state", "state")
  optional_attr(attrs, fields, "trigger_id", "trigger")
  optional_attr(attrs, fields, "thread_id", "thread")
  optional_attr(attrs, fields, "content_ref", "ref")
  let text = match fields.get("text") {
    Some(String(value)) => value
    Some(value) => value.stringify()
    None => ""
  }
  let children : Array[String] = [text_element("input_text", text)]
  match fields.get("attachments") {
    Some(Array(items)) =>
      for item in items {
        guard item is Object(attachment) else { continue }
        let attachment_attrs : Array[XmlAttr] = []
        optional_attr(attachment_attrs, attachment, "id", "id")
        optional_attr(attachment_attrs, attachment, "name", "name")
        optional_attr(
          attachment_attrs, attachment, "content_type", "content_type",
        )
        optional_attr(attachment_attrs, attachment, "size", "size")
        if !attachment_attrs.is_empty() {
          children.push(element("attachment", attrs=attachment_attrs))
        }
      }
    _ => ()
  }
  element("input", attrs~, children~)
}

///|
fn inputs_element(inputs : Array[Json]) -> String {
  element("inputs", children=inputs.map(input_element))
}

///|
fn array_item_name(name : String) -> String {
  match name {
    "repositories" => "repository"
    "trigger_ids" => "trigger_id"
    _ => "item"
  }
}

///|
fn json_node(name : String, value : Json) -> String? {
  match value {
    Null => None
    String(text) => Some(text_element(name, text))
    Object(fields) => {
      let children : Array[String] = []
      for key, item in fields {
        if json_node(key, item) is Some(node) {
          children.push(node)
        }
      }
      Some(element(name, children~))
    }
    Array(items) => {
      let children : Array[String] = []
      for item in items {
        if json_node(array_item_name(name), item) is Some(node) {
          children.push(node)
        }
      }
      Some(element(name, children~))
    }
    _ => Some(text_element(name, value.stringify()))
  }
}

///|
fn bool_text(value : Bool) -> String {
  if value {
    "true"
  } else {
    "false"
  }
}

///|
fn optional_id_attr(
  attrs : Array[XmlAttr],
  name : String,
  value : Int64?,
) -> Unit {
  if value is Some(id) {
    attrs.push(attr(name, id.to_string()))
  }
}

///|
fn trigger_context(
  trigger : @orchestration.Trigger,
  fact : @orchestration.TriggerFacts,
) -> String {
  let attrs : Array[XmlAttr] = [
    attr("id", trigger.id.to_string()),
    attr("kind", trigger.kind),
  ]
  optional_id_attr(attrs, "thread", trigger.thread_id)
  optional_id_attr(attrs, "ticket", trigger.ticket_id)
  optional_id_attr(attrs, "assignment", trigger.assignment_id)
  optional_id_attr(attrs, "request", trigger.request_id)
  attrs.push(attr("human", bool_text(trigger.is_human)))
  attrs.push(attr("addressed", bool_text(trigger.addressed is Some(_))))
  attrs.push(attr("required", bool_text(trigger.required())))
  attrs.push(attr("time", trigger.occurred_at))
  let children : Array[String] = []
  if trigger.actor is Some(actor) {
    children.push(text_element("actor", actor))
  }
  children.push(text_element("trigger_text", trigger.content))
  if !fact.handed_back.is_empty() {
    children.push(
      element(
        "handed_back",
        children=fact.handed_back.map(item => {
          element("ticket", attrs=[
            attr("id", item.ticket_id.to_string()),
            attr("reason", item.reason),
          ])
        }),
      ),
    )
  }
  if !fact.delivered_to.is_empty() {
    children.push(
      element(
        "delivered_to",
        children=fact.delivered_to.map(id => {
          element("ticket", attrs=[attr("id", id.to_string())])
        }),
      ),
    )
  }
  element("trigger", attrs~, children~)
}

///|
fn ticket_card(ticket : @orchestration.EvalTicket) -> String {
  let attrs : Array[XmlAttr] = [
    attr("id", ticket.id.to_string()),
    attr("status", ticket.status),
  ]
  if ticket.outcome is Some(outcome) {
    attrs.push(attr("outcome", outcome))
  }
  let children : Array[String] = [
    text_element("title", ticket.title),
    text_element("scope", ticket.scope),
  ]
  children.push(
    element(
      "subscriptions",
      children=ticket.subscriptions.map(item => {
        element("subscription", attrs=[
          attr("thread", item.thread_id.to_string()),
          attr("kind", item.kind),
        ])
      }),
    ),
  )
  element("ticket", attrs~, children~)
}

///|
/// Renders a frozen Eval as the pseudo-XML user prompt for one Router turn.
///
/// - `batch`: the frozen Eval and all Triggers selected for the turn.
/// - `facts`: routing facts loaded for the batch.
/// - Returns: prompt text with Eval and Trigger metadata in attributes, actor,
///   content, handback and delivery state in child elements, related Tickets
///   with their subscriptions, and the total count of related Tickets.
///   Values are not XML-escaped.
pub fn eval_context(
  batch : @orchestration.Eval,
  facts~ : @orchestration.EvalFacts,
) -> String {
  let triggers : Array[String] = []
  for i, trigger in batch.triggers {
    guard i < facts.triggers.length() else { continue }
    triggers.push(trigger_context(trigger, facts.triggers[i]))
  }
  let tickets = element(
    "tickets",
    attrs=[attr("total", facts.tickets_total.to_string())],
    children=facts.tickets.map(ticket_card),
  )
  element(
    "eval",
    attrs=[
      attr("id", batch.id.to_string()),
      attr("thread", batch.thread_id.to_string()),
    ],
    children=[element("triggers", children=triggers), tickets],
  )
}

///|
/// Renders the follow-up prompt for required Triggers still missing Decisions.
///
/// - `missing`: string Trigger IDs that must be resolved by tools.
/// - Returns: pseudo-XML prompt text containing the instruction and one
///   `trigger_id` element per missing Trigger. An empty array still renders an
///   empty `trigger_ids` section; callers normally avoid that case.
pub fn unresolved_followup(missing : Array[String]) -> String {
  element(
    "router_followup",
    attrs=[attr("kind", "unresolved_required_triggers")],
    children=[
      text_element(
        "instruction", "Resolve these unanswered required trigger_ids with tools, without repeating committed actions.",
      ),
      element(
        "trigger_ids",
        children=missing.map(id => text_element("trigger_id", id)),
      ),
    ],
  )
}

///|
/// Renders one delegated Worker turn as pseudo-XML prompt text.
///
/// `assignment` is included as a root attribute. Empty optional sections are
/// omitted. `environment` accepts the existing structured worker
/// environment JSON and renders objects recursively; null fields are omitted.
/// `inputs` uses the scheduler input object shape with `id`, `kind`, `context`,
/// `text`, and optional `attachments` fields. Each attachment renders metadata
/// attributes under its input when present. The result is not strict XML and
/// values are not escaped.
pub fn worker_task_prompt(
  assignment~ : Int64,
  title~ : String,
  channel_purpose~ : String,
  mandate~ : String,
  inputs~ : Array[Json],
  environment~ : Json? = None,
  instructions~ : String = "",
) -> String {
  let attrs : Array[XmlAttr] = []
  attrs.push(attr("assignment", assignment.to_string()))
  let children : Array[String] = []
  if !instructions.trim().is_empty() {
    children.push(text_element("instructions", instructions))
  }
  children.push(text_element("title", title))
  if !channel_purpose.trim().is_empty() {
    children.push(text_element("channel_purpose", channel_purpose))
  }
  children.push(text_element("mandate", mandate))
  if environment is Some(value) {
    if json_node("environment", value) is Some(node) {
      children.push(node)
    }
  }
  if !inputs.is_empty() {
    children.push(inputs_element(inputs))
  }
  element("worker_task", attrs~, children~)
}

///|
/// Renders one ownership notice as pseudo-XML for a Router turn.
///
/// - `notice`: the owned follow-up notice and its owning Ticket.
/// - Returns: prompt text stating that the Trigger belongs to the Ticket with
///   its title and scope and cannot be routed elsewhere; only stopping at the
///   person's request is allowed.
pub fn owned_notice(notice : @orchestration.Notice) -> String {
  let attrs : Array[XmlAttr] = [
    attr("notice", notice.id.to_string()),
    attr("trigger", notice.trigger_id.to_string()),
    attr("ticket", notice.ticket_id.to_string()),
    attr("thread", notice.thread_id.to_string()),
    attr("time", notice.occurred_at),
  ]
  let children : Array[String] = [
    text_element(
      "instruction",
      "This human follow-up is owned by Ticket \{notice.ticket_id}. Do not route it elsewhere. You may only stop the Ticket when the person explicitly asks to stop the work.",
    ),
    text_element("title", notice.ticket_title),
    text_element("scope", notice.ticket_scope),
  ]
  if notice.actor is Some(actor) {
    children.push(text_element("actor", actor))
  }
  children.push(text_element("message", notice.content))
  element("owned_followup", attrs~, children~)
}
