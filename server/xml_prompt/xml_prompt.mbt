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
        if json_node("item", item) is Some(node) {
          children.push(node)
        }
      }
      Some(element(name, children~))
    }
    _ => Some(text_element(name, value.stringify()))
  }
}

///|
fn event_context(event : @orchestration.Event) -> String {
  let attrs : Array[XmlAttr] = [
    attr("id", event.id.to_string()),
    attr("kind", event.kind),
  ]
  optional_id_attr(attrs, "assignment", event.assignment_id)
  optional_id_attr(attrs, "request", event.request_id)
  attrs.push(attr("human", bool_text(event.is_human)))
  attrs.push(attr("addressed", bool_text(event.addressed is Some(_))))
  attrs.push(attr("required", bool_text(event.required())))
  attrs.push(attr("time", event.occurred_at))
  let children : Array[String] = []
  if event.actor is Some(actor) {
    children.push(text_element("actor", actor))
  }
  children.push(text_element("event_text", event.content))
  element("event", attrs~, children~)
}

///|
fn ticket_card(ticket : @orchestration.TicketView) -> String {
  let attrs : Array[XmlAttr] = [
    attr("id", ticket.id.to_string()),
    attr("status", ticket.status),
    attr("event", ticket.origin_event_id.to_string()),
  ]
  if ticket.outcome is Some(outcome) {
    attrs.push(attr("outcome", outcome))
  }
  element("ticket", attrs~, children=[
    text_element("title", ticket.title),
    text_element("brief", ticket.brief),
  ])
}

///|
/// Renders one Servant batch as the pseudo-XML user prompt.
pub fn batch_context(batch : @orchestration.Batch) -> String {
  let events = element("events", children=batch.events.map(event_context))
  let tickets = element("tickets", children=batch.tickets.map(ticket_card))
  let attrs : Array[XmlAttr] = [
    attr("thread", batch.thread_id.to_string()),
    attr("last_event", batch.max_event_id.to_string()),
  ]
  if batch.attempt > 1 {
    attrs.push(attr("attempt", batch.attempt.to_string()))
  }
  element("servant_batch", attrs~, children=[events, tickets])
}

///|
/// Renders one delegated Worker turn as pseudo-XML prompt text.
pub fn worker_task_prompt(
  assignment~ : Int64,
  title~ : String,
  channel_purpose~ : String,
  brief~ : String,
  events~ : Array[Json],
  environment~ : Json? = None,
  instructions~ : String = "",
) -> String {
  let attrs : Array[XmlAttr] = [attr("assignment", assignment.to_string())]
  let children : Array[String] = []
  if !instructions.trim().is_empty() {
    children.push(text_element("instructions", instructions))
  }
  children.push(text_element("title", title))
  if !channel_purpose.trim().is_empty() {
    children.push(text_element("channel_purpose", channel_purpose))
  }
  children.push(text_element("brief", brief))
  if environment is Some(value) {
    if json_node("environment", value) is Some(node) {
      children.push(node)
    }
  }
  if !events.is_empty() {
    children.push(
      element(
        "events",
        children=events.map(event => {
          guard event is Object(fields) else {
            return text_element("event", event.stringify())
          }
          let event_attrs : Array[XmlAttr] = []
          optional_attr(event_attrs, fields, "id", "id")
          optional_attr(event_attrs, fields, "kind", "kind")
          optional_attr(event_attrs, fields, "actor", "actor")
          optional_attr(event_attrs, fields, "time", "time")
          optional_attr(event_attrs, fields, "human", "human")
          let text = match fields.get("text") {
            Some(String(value)) => value
            Some(value) => value.stringify()
            None => ""
          }
          let event_children : Array[String] = [
            text_element("event_text", text),
          ]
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
                  event_children.push(
                    element("attachment", attrs=attachment_attrs),
                  )
                }
              }
            _ => ()
          }
          element("event", attrs=event_attrs, children=event_children)
        }),
      ),
    )
  }
  element("worker_task", attrs~, children~)
}
