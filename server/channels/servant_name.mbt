///|
/// Identifies the conversational agent independently of its model provider.
pub struct ServantName {
  handle : String
  label : String
}

///|
pub let default_servant : ServantName = { handle: "ds", label: "DS", }

///|
/// Parses a handle without the @ prefix. Rejects empty names and characters
/// outside ASCII letters, digits and underscores.
pub fn ServantName::parse(value : String) -> ServantName raise {
  let handle = value.trim().to_owned().to_lower()
  guard !handle.is_empty() else { raise InvalidRequest }
  for c in handle {
    guard c is ('a'..<='z' | '0'..<='9' | '_') else { raise InvalidRequest }
  }
  if handle == default_servant.handle {
    default_servant
  } else {
    { handle, label: value.trim().to_owned(), }
  }
}
