///|
/// A linear Pi journal backed by a PostgreSQL session and a local read snapshot.
/// Reopen after a failed write to reconcile the snapshot with the database.
pub struct PostgresSessionJournal {
  priv db : @database.DB
  priv session_id : Int64
  priv entries : Array[@agent_session.SessionEntry]
  priv ids : Set[String]
  priv rand : @random.Rand
  priv mut writable : Bool
}

///|
/// Loads an existing AgentSession from `db` in append order, including custom
/// entries. Fails for a missing session, invalid Pi data or a broken parent chain.
pub async fn PostgresSessionJournal::open(
  db : @database.DB,
  session_id : Int64,
) -> PostgresSessionJournal {
  let sql =
    #|SELECT e.entry_data::text
    #|FROM agent_sessions s
    #|LEFT JOIN session_entries e ON e.session_id = s.id
    #|WHERE s.id = $1
    #|ORDER BY e.seq
  let rows = db.query_all(sql, params=[session_id])
  guard !rows.is_empty() else { fail("unknown agent session \{session_id}") }
  let entries : Array[@agent_session.SessionEntry] = []
  let ids = Set([])
  for row in rows {
    let data : String? = row.get(0)
    guard data is Some(data) else { continue }
    let entry : @agent_session.SessionEntry = @json.from_json(@json.parse(data))
    guard entry.parent_id == entries.last().map(e => e.id) else {
      fail("broken parent chain at session entry \{entry.id}")
    }
    entries.push(entry)
    ids.insert(entry.id)
  }
  { db, session_id, entries, ids, rand: @random.Rand(), writable: true, }
}

///|
pub extend PostgresSessionJournal with @agent_session.SessionJournal::{
  generate_id,
  get_entries,
  append,
}

///|
pub impl @agent_session.SessionJournal for PostgresSessionJournal with fn generate_id(
  self,
) {
  for ;; {
    let id = self.rand.uint64().to_string(radix=16)
    if !self.ids.contains(id) {
      return id
    }
  }
}

///|
pub impl @agent_session.SessionJournal for PostgresSessionJournal with fn get_entries(
  self,
) {
  self.entries
}

///|
pub impl @agent_session.SessionJournal for PostgresSessionJournal with fn append(
  self,
  batch,
) {
  guard self.writable else { fail("journal is busy or needs reopening") }
  if batch.is_empty() {
    return []
  }
  self.writable = false
  let leaf = self.entries.last().map(e => e.id)
  let stored = self.db.with_transaction(tx => {
    append_entries(tx, self.session_id, leaf, batch)
  })
  self.entries.append(stored)
  for entry in stored {
    self.ids.insert(entry.id)
  }
  self.writable = true
  stored
}

///|
/// Seeds a fresh Journal in the transaction that ended the previous session.
/// Fails if the locked source changed after its snapshot or the destination already has entries.
pub async fn PostgresSessionJournal::handoff_to(
  self : PostgresSessionJournal,
  tx : @database.Transaction,
  session_id : Int64,
  batch : ArrayView[@agent_session.NewSessionEntry],
) -> Unit {
  check_leaf(tx, self.session_id, self.entries.last().map(entry => entry.id))
  ignore(append_entries(tx, session_id, None, batch))
}

///|
async fn append_entries(
  tx : @database.Transaction,
  session_id : Int64,
  leaf : String?,
  batch : ArrayView[@agent_session.NewSessionEntry],
) -> Array[@agent_session.SessionEntry] {
  let stored : Array[@agent_session.SessionEntry] = []
  ignore(
    tx.query_one("SELECT id FROM agent_sessions WHERE id = $1 FOR UPDATE", params=[
      session_id,
    ]),
  )
  check_leaf(tx, session_id, leaf)
  let mut parent_id = leaf
  for item in batch {
    let entry : @agent_session.SessionEntry = {
      id: item.id,
      parent_id,
      timestamp: @env.now(),
      content: item.content,
    }
    ignore(
      tx.execute(
        "INSERT INTO session_entries (session_id, entry_id, entry_data) VALUES ($1, $2, $3::text::jsonb)",
        params=[session_id, entry.id, entry.to_json().stringify()],
      ),
    )
    stored.push(entry)
    parent_id = Some(entry.id)
  }
  stored
}

///|
async fn check_leaf(
  tx : @database.Transaction,
  session_id : Int64,
  leaf : String?,
) -> Unit {
  let last = tx.query_opt(
    "SELECT entry_id FROM session_entries WHERE session_id = $1 ORDER BY seq DESC LIMIT 1",
    params=[session_id],
  )
  let current : String? = match last {
    Some(row) => Some(row.get(0))
    None => None
  }
  guard current == leaf else { fail("stale journal; reopen before appending") }
}
