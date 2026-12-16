///|
/// A deployment-defined Worker and its Channel configuration policy.
#derive(ToJson)
pub(all) struct WorkerDefinition {
  snapshot : Json
  channel_managed : Bool
}
