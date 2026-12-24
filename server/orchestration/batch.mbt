///|
pub(all) struct Event {
  id : Int64
  thread_id : Int64
  channel_id : Int64
  kind : String
  actor : String?
  is_human : Bool
  addressed : String?
  content : String
  occurred_at : String
  message_id : String?
  assignment_id : Int64?
  request_id : Int64?
}

///|
/// Whether an Event needs a disposition from Servant before its batch is consumed.
pub fn Event::required(self : Event) -> Bool {
  (self.is_human && self.addressed is Some(_)) || self.assignment_id is Some(_)
}

///|
pub(all) struct TicketView {
  id : Int64
  title : String
  brief : String
  status : String
  outcome : String?
  origin_event_id : Int64
}

///|
pub(all) struct Batch {
  thread_id : Int64
  channel_id : Int64
  max_event_id : Int64
  events : Array[Event]
  tickets : Array[TicketView]
}

///|
fn decode_event(row : @database.Row) -> (Event, Bool) raise {
  let event : Event = {
    id: row.get(0),
    thread_id: row.get(1),
    channel_id: row.get(2),
    kind: row.get(3),
    actor: row.get(4),
    is_human: row.get(5),
    addressed: row.get(6),
    content: row.get(7),
    occurred_at: row.get(8),
    message_id: row.get(9),
    assignment_id: row.get(10),
    request_id: row.get(11),
  }
  (event, row.get(12))
}

///|
async fn save_offset(
  tx : @database.Transaction,
  thread_id : Int64,
  event_id : Int64,
) -> Unit {
  ignore(
    tx.execute(
      (
        #|INSERT INTO servant_offsets(thread_id,last_event_id,updated_at)
        #|VALUES ($1,$2,now())
        #|ON CONFLICT(thread_id) DO UPDATE SET
        #| last_event_id=GREATEST(servant_offsets.last_event_id,EXCLUDED.last_event_id),
        #| updated_at=now()
      ),
      params=[thread_id, event_id],
    ),
  )
}

///|
/// Reads and acknowledges the next batch of Events for one Thread after its Servant offset.
///
/// The Thread offset advances to the batch maximum inside the same transaction,
/// so a failed Servant turn does not replay the batch. Muted unaddressed human
/// Events are skipped and acknowledged without entering the prompt. Returns None
/// when no visible Events remain.
pub async fn begin_batch(
  db : @database.DB,
  servant : Servant,
  thread_id : Int64,
  limit~ : Int32 = 32,
) -> Batch? {
  guard limit > 0 else { raise InvalidInput("limit") }
  db.with_transaction(tx => {
    lock_servant(tx, servant)
    guard tx.query_opt(
        (
          #|SELECT th.id FROM threads th JOIN sources s ON s.id=th.source_id
          #|WHERE th.id=$1 AND s.channel_id=$2 AND th.status='active' FOR UPDATE OF th
        ),
        params=[thread_id, servant.channel_id],
      )
      is Some(_) else {
      raise InactiveThread
    }
    let mut offset : Int64 = match
      tx.query_opt(
        "SELECT last_event_id FROM servant_offsets WHERE thread_id=$1 FOR UPDATE",
        params=[thread_id],
      ) {
      Some(row) => row.get(0)
      None => 0L
    }
    let sql =
      #|SELECT e.id,e.thread_id,e.channel_id,e.kind,e.actor,e.is_human,e.addressed,
      #| e.content_snapshot,e.occurred_at::text,e.meta->>'message_id',
      #| e.assignment_id,e.request_event_id,
      #| (th.muted_until IS NOT NULL AND e.created_at <= th.muted_until
      #|  AND e.is_human AND e.addressed IS NULL)
      #|FROM events e JOIN threads th ON th.id=e.thread_id
      #|WHERE e.thread_id=$1 AND e.id>$2
      #|ORDER BY e.id LIMIT $3::int
    let mut visible : Array[Event] = []
    let mut max_event_id : Int64 = 0
    while true {
      let rows = tx.query_all(sql, params=[thread_id, offset, limit])
      guard !rows.is_empty() else { return None }
      let mut next_offset : Int64 = offset
      visible = []
      for row in rows {
        let (event, muted) = decode_event(row)
        next_offset = event.id
        if !muted {
          visible.push(event)
        }
      }
      max_event_id = next_offset
      if !visible.is_empty() {
        break
      }
      save_offset(tx, thread_id, next_offset)
      offset = next_offset
    }
    save_offset(tx, thread_id, max_event_id)
    let ticket_sql =
      #|SELECT t.id,t.title,t.brief,t.status,t.outcome,t.origin_event_id
      #|FROM tickets t JOIN events e ON e.id=t.origin_event_id
      #|WHERE t.channel_id=$1 AND e.thread_id=$2
      #|ORDER BY (t.status='open') DESC,t.updated_at DESC LIMIT 8
    let tickets = tx
      .query_all(ticket_sql, params=[servant.channel_id, thread_id])
      .map(row => {
        id: row.get(0),
        title: row.get(1),
        brief: row.get(2),
        status: row.get(3),
        outcome: row.get(4),
        origin_event_id: row.get(5),
      })
    Some({
      thread_id,
      channel_id: servant.channel_id,
      max_event_id,
      events: visible,
      tickets,
    })
  })
}

///|
/// Commits additional batch side effects after the Thread offset has been acknowledged.
pub async fn finish_batch(
  db : @database.DB,
  servant : Servant,
  thread_id : Int64,
  on_completed~ : async (@database.Transaction) -> Unit = _ => (),
) -> Unit {
  db.with_transaction(tx => {
    lock_servant(tx, servant)
    ignore(
      tx.query_opt("SELECT id FROM threads WHERE id=$1 FOR UPDATE", params=[
        thread_id,
      ]),
    )
    on_completed(tx)
  })
}
