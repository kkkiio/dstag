///|
pub(all) suberror ChannelError {
  NotFound
  InvalidRequest
}

///|
/// Creates a Channel within the caller's connection or transaction.
pub async fn create_channel(
  db : &@database.GenericClient,
  channel_alias~ : String,
  name~ : String,
  config~ : Json = {},
) -> Int64 {
  guard !channel_alias.trim().is_empty() && !name.trim().is_empty() else {
    raise InvalidRequest
  }
  let sql =
    #|INSERT INTO channels (alias, name, config)
    #|VALUES ($1, $2, $3::text::jsonb) RETURNING id
  db.query_one(sql, params=[channel_alias, name, config.stringify()]).get(0)
}

///|
/// Registers a Source with a globally unique alias in one Channel.
pub async fn create_source(
  db : &@database.GenericClient,
  channel_id~ : Int64,
  source_alias~ : String,
  name~ : String,
  kind~ : String,
  config~ : Json = {},
) -> Int64 {
  guard !source_alias.trim().is_empty() &&
    !name.trim().is_empty() &&
    !kind.trim().is_empty() else {
    raise InvalidRequest
  }
  let sql =
    #|INSERT INTO sources (channel_id, alias, name, type, config)
    #|VALUES ($1, $2, $3, $4, $5::text::jsonb) RETURNING id
  db
  .query_one(sql, params=[
    channel_id,
    source_alias,
    name,
    kind,
    config.stringify(),
  ])
  .get(0)
}
