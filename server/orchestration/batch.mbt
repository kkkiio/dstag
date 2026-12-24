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
  first_event_id : Int64
  max_event_id : Int64
  attempt_id : Int64
  attempt : Int32
  events : Array[Event]
  tickets : Array[TicketView]
}

///|
#derive(Eq, Debug)
pub(all) enum BatchFailure {
  Lost
  Retry
  Skipped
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
fn decode_scan_event(row : @database.Row) -> (Event, Bool, String, Bool) raise {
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
  (event, row.get(12), row.get(13), row.get(14))
}

///|
fn triggers(
  event : Event,
  muted : Bool,
  thread_status : String,
  has_addressed : Bool,
) -> Bool {
  if thread_status != "active" {
    return false
  }
  if event.assignment_id is Some(_) {
    return true
  }
  if event.is_human {
    if event.addressed is Some(_) {
      return true
    }
    return !muted && has_addressed
  }
  false
}

///|
fn muted_event(event : Event, muted : Bool) -> Bool {
  event.is_human && event.addressed is None && muted
}

///|
fn retry_delay(attempt : Int32) -> Int32 {
  if attempt <= 1 {
    1
  } else {
    5
  }
}

///|
async fn load_tickets(
  tx : @database.Transaction,
  channel_id : Int64,
  thread_id : Int64,
) -> Array[TicketView] {
  let sql =
    #|SELECT t.id,t.title,t.brief,t.status,t.outcome,t.origin_event_id
    #|FROM tickets t JOIN events e ON e.id=t.origin_event_id
    #|WHERE t.channel_id=$1 AND e.thread_id=$2
    #|ORDER BY (t.status='open') DESC,t.updated_at DESC LIMIT 8
  tx
  .query_all(sql, params=[channel_id, thread_id])
  .map(row => {
    id: row.get(0),
    title: row.get(1),
    brief: row.get(2),
    status: row.get(3),
    outcome: row.get(4),
    origin_event_id: row.get(5),
  })
}

///|
async fn load_events(
  tx : @database.Transaction,
  channel_id : Int64,
  thread_id : Int64,
  first_event_id : Int64,
  last_event_id : Int64,
) -> Array[Event] {
  let sql =
    #|SELECT e.id,e.thread_id,e.channel_id,e.kind,e.actor,e.is_human,e.addressed,
    #| e.content_snapshot,e.occurred_at::text,e.meta->>'message_id',
    #| e.assignment_id,e.request_event_id,
    #| (th.muted_until IS NOT NULL AND e.created_at <= th.muted_until
    #|  AND e.is_human AND e.addressed IS NULL)
    #|FROM events e JOIN threads th ON th.id=e.thread_id
    #|WHERE e.channel_id=$1 AND e.thread_id=$2 AND e.id >= $3 AND e.id <= $4
    #|ORDER BY e.id
  let events : Array[Event] = []
  for
    row in tx.query_all(sql, params=[
      channel_id, thread_id, first_event_id, last_event_id,
    ]) {
    let (event, muted) = decode_event(row)
    if !muted_event(event, muted) {
      events.push(event)
    }
  }
  events
}

///|
/// Returns the Channels that have due consumer work.
pub async fn due_channels(db : @database.DB) -> Array[Int64] {
  let sql =
    #|SELECT DISTINCT c.id
    #|FROM channels c
    #|JOIN sources s ON s.channel_id=c.id
    #|LEFT JOIN servant_consumers o ON o.channel_id=c.id
    #|WHERE COALESCE((c.config->>'servant_enabled')::boolean,true)
    #|AND (
    #|  CASE WHEN o.batch_last_event_id IS NOT NULL THEN
    #|    o.next_attempt_at IS NULL OR o.next_attempt_at <= now()
    #|  ELSE
    #|    EXISTS(SELECT 1 FROM events e
    #|      WHERE e.channel_id=c.id AND e.id > COALESCE(o.last_event_id,0))
    #|  END
    #|)
  db.query_all(sql).map(row => (row.get(0) : Int64))
}

///|
/// Claims the next ready Thread batch for one Channel.
///
/// Recovers interrupted running attempts, skips events that do not trigger
/// Servant, advances the Channel cursor past those events, and records a new
/// attempt before returning the batch. Returns None when the Channel has no
/// due work.
pub async fn begin_batch(
  db : @database.DB,
  servant : Servant,
  limit~ : Int32 = 32,
) -> Batch? {
  guard limit > 0 else { raise InvalidInput("limit") }
  db.with_transaction(tx => {
    lock_servant(tx, servant)
    let enabled : Bool = tx
      .query_one(
        "SELECT COALESCE((config->>'servant_enabled')::boolean,true) FROM channels WHERE id=$1",
        params=[servant.channel_id],
      )
      .get(0)
    guard enabled else { return None }
    ignore(
      tx.execute(
        "INSERT INTO servant_consumers(channel_id) VALUES($1) ON CONFLICT(channel_id) DO NOTHING",
        params=[servant.channel_id],
      ),
    )
    let consumer = tx.query_one(
      (
        #|SELECT last_event_id,batch_thread_id,batch_first_event_id,batch_last_event_id,
        #| attempts,(next_attempt_at IS NULL OR next_attempt_at <= now())
        #|FROM servant_consumers WHERE channel_id=$1 FOR UPDATE
      ),
      params=[servant.channel_id],
    )
    let mut cursor : Int64 = consumer.get(0)
    let mut batch_thread_id : Int64? = consumer.get(1)
    let mut batch_first_event_id : Int64? = consumer.get(2)
    let mut batch_last_event_id : Int64? = consumer.get(3)
    let mut attempts : Int32 = consumer.get(4)
    let due : Bool = consumer.get(5)
    let running = tx.query_opt(
      (
        #|SELECT id,attempt FROM servant_attempts
        #|WHERE channel_id=$1 AND status='running' ORDER BY id DESC LIMIT 1 FOR UPDATE
      ),
      params=[servant.channel_id],
    )
    if running is Some(row) && batch_thread_id is Some(_) {
      let attempt : Int32 = row.get(1)
      let error = "Servant consumer interrupted"
      if attempt < 3 {
        ignore(
          tx.execute(
            "UPDATE servant_attempts SET status='failed',error=$2,finished_at=now() WHERE channel_id=$1 AND status='running'",
            params=[servant.channel_id, error],
          ),
        )
        ignore(
          tx.execute(
            "UPDATE servant_consumers SET next_attempt_at=clock_timestamp()+make_interval(secs=>$2::int),last_error=$3,updated_at=now() WHERE channel_id=$1",
            params=[servant.channel_id, retry_delay(attempt), error],
          ),
        )
        return None
      }
      ignore(
        tx.execute(
          "UPDATE servant_attempts SET status='skipped',error=$2,finished_at=now() WHERE channel_id=$1 AND status='running'",
          params=[servant.channel_id, error],
        ),
      )
      let batch_last = batch_last_event_id.unwrap()
      if batch_last > cursor {
        cursor = batch_last
      }
      ignore(
        tx.execute(
          (
            #|UPDATE servant_consumers SET last_event_id=$2,
            #| batch_thread_id=NULL,batch_first_event_id=NULL,batch_last_event_id=NULL,
            #| attempts=0,next_attempt_at=NULL,last_error=$3,updated_at=now()
            #|WHERE channel_id=$1
          ),
          params=[servant.channel_id, cursor, error],
        ),
      )
      batch_thread_id = None
      batch_first_event_id = None
      batch_last_event_id = None
      attempts = 0
    }
    if batch_thread_id is Some(thread_id) {
      guard due else { return None }
      let first = batch_first_event_id.unwrap()
      let last = batch_last_event_id.unwrap()
      let next_attempt : Int32 = attempts + 1
      let attempt_id : Int64 = tx
        .query_one(
          (
            #|INSERT INTO servant_attempts(channel_id,thread_id,first_event_id,last_event_id,attempt,status)
            #|VALUES($1,$2,$3,$4,$5,'running') RETURNING id
          ),
          params=[servant.channel_id, thread_id, first, last, next_attempt],
        )
        .get(0)
      ignore(
        tx.execute(
          "UPDATE servant_consumers SET attempts=$2,next_attempt_at=NULL,updated_at=now() WHERE channel_id=$1",
          params=[servant.channel_id, next_attempt],
        ),
      )
      let events = load_events(tx, servant.channel_id, thread_id, first, last)
      let tickets = load_tickets(tx, servant.channel_id, thread_id)
      return Some({
        thread_id,
        channel_id: servant.channel_id,
        first_event_id: first,
        max_event_id: last,
        attempt_id,
        attempt: next_attempt,
        events,
        tickets,
      })
    }
    let mut scan_after = cursor
    let mut committed_cursor = cursor
    let mut batch_thread : Int64 = 0
    let mut batch_first : Int64 = 0
    let mut batch_last : Int64 = 0
    let mut batch_events : Array[Event] = []
    let mut batch_count = 0
    let mut batch_found = false
    let mut done = false
    let scan_sql =
      #|SELECT e.id,e.thread_id,e.channel_id,e.kind,e.actor,e.is_human,e.addressed,
      #| e.content_snapshot,e.occurred_at::text,e.meta->>'message_id',
      #| e.assignment_id,e.request_event_id,
      #| (th.muted_until IS NOT NULL AND e.created_at <= th.muted_until),
      #| th.status,
      #| EXISTS(SELECT 1 FROM events prev WHERE prev.thread_id=e.thread_id
      #|   AND prev.id<e.id AND prev.is_human AND prev.addressed IS NOT NULL)
      #|FROM events e JOIN threads th ON th.id=e.thread_id
      #|WHERE e.channel_id=$1 AND e.id>$2
      #|ORDER BY e.id LIMIT $3::int
    while !done {
      let rows = tx.query_all(scan_sql, params=[
        servant.channel_id,
        scan_after,
        128,
      ])
      if rows.is_empty() {
        done = true
        break
      }
      for row in rows {
        let (event, muted, thread_status, has_addressed) = decode_scan_event(
          row,
        )
        if !batch_found {
          if triggers(event, muted, thread_status, has_addressed) {
            batch_found = true
            batch_thread = event.thread_id
            batch_first = event.id
            batch_last = event.id
            batch_events = [event]
            batch_count = 1
            scan_after = event.id
            if batch_count >= limit {
              done = true
              break
            }
          } else {
            committed_cursor = event.id
            scan_after = event.id
          }
        } else if event.thread_id == batch_thread && batch_count < limit {
          batch_last = event.id
          batch_count += 1
          scan_after = event.id
          if !muted_event(event, muted) {
            batch_events.push(event)
          }
          if batch_count >= limit {
            done = true
            break
          }
        } else {
          done = true
          break
        }
      }
      if rows.length() < 128 {
        done = true
      }
    }
    if !batch_found {
      ignore(
        tx.execute(
          "UPDATE servant_consumers SET last_event_id=GREATEST(last_event_id,$2),updated_at=now() WHERE channel_id=$1",
          params=[servant.channel_id, scan_after],
        ),
      )
      return None
    }
    ignore(
      tx.execute(
        "UPDATE servant_consumers SET last_event_id=GREATEST(last_event_id,$2) WHERE channel_id=$1",
        params=[servant.channel_id, committed_cursor],
      ),
    )
    let attempt_id : Int64 = tx
      .query_one(
        (
          #|INSERT INTO servant_attempts(channel_id,thread_id,first_event_id,last_event_id,attempt,status)
          #|VALUES($1,$2,$3,$4,1,'running') RETURNING id
        ),
        params=[servant.channel_id, batch_thread, batch_first, batch_last],
      )
      .get(0)
    ignore(
      tx.execute(
        (
          #|UPDATE servant_consumers SET
          #| batch_thread_id=$2,batch_first_event_id=$3,batch_last_event_id=$4,
          #| attempts=1,next_attempt_at=NULL,last_error=NULL,updated_at=now()
          #|WHERE channel_id=$1
        ),
        params=[servant.channel_id, batch_thread, batch_first, batch_last],
      ),
    )
    let tickets = load_tickets(tx, servant.channel_id, batch_thread)
    Some({
      thread_id: batch_thread,
      channel_id: servant.channel_id,
      first_event_id: batch_first,
      max_event_id: batch_last,
      attempt_id,
      attempt: 1,
      events: batch_events,
      tickets,
    })
  })
}

///|
/// Marks an attempt succeeded, commits additional effects, and advances the Channel cursor.
pub async fn finish_batch(
  db : @database.DB,
  servant : Servant,
  batch : Batch,
  on_completed~ : async (@database.Transaction) -> Unit = _ => (),
) -> Bool {
  db.with_transaction(tx => {
    lock_servant(tx, servant)
    ignore(
      tx.query_opt(
        "SELECT channel_id FROM servant_consumers WHERE channel_id=$1 FOR UPDATE",
        params=[servant.channel_id],
      ),
    )
    let owned = tx.query_opt(
      (
        #|UPDATE servant_attempts SET status='succeeded',finished_at=now()
        #|WHERE id=$1 AND channel_id=$2 AND status='running' RETURNING id
      ),
      params=[batch.attempt_id, servant.channel_id],
    )
    guard owned is Some(_) else { return false }
    on_completed(tx)
    ignore(
      tx.execute(
        (
          #|UPDATE servant_consumers SET
          #| last_event_id=GREATEST(last_event_id,$2),
          #| batch_thread_id=NULL,batch_first_event_id=NULL,batch_last_event_id=NULL,
          #| attempts=0,next_attempt_at=NULL,last_error=NULL,updated_at=now()
          #|WHERE channel_id=$1
        ),
        params=[servant.channel_id, batch.max_event_id],
      ),
    )
    true
  })
}

///|
/// Records a failed attempt and either schedules a retry or skips the batch.
pub async fn fail_batch(
  db : @database.DB,
  servant : Servant,
  batch : Batch,
  error : String,
) -> BatchFailure {
  db.with_transaction(tx => {
    lock_servant(tx, servant)
    ignore(
      tx.query_opt(
        "SELECT channel_id FROM servant_consumers WHERE channel_id=$1 FOR UPDATE",
        params=[servant.channel_id],
      ),
    )
    let changed = tx.query_opt(
      (
        #|UPDATE servant_attempts SET
        #| status=CASE WHEN attempt < 3 THEN 'failed' ELSE 'skipped' END,
        #| error=$3,finished_at=now()
        #|WHERE id=$1 AND channel_id=$2 AND status='running'
        #|RETURNING attempt,status
      ),
      params=[batch.attempt_id, servant.channel_id, error],
    )
    guard changed is Some(row) else { return Lost }
    let attempt : Int32 = row.get(0)
    let status : String = row.get(1)
    if status == "skipped" {
      ignore(
        tx.execute(
          (
            #|UPDATE servant_consumers SET
            #| last_event_id=GREATEST(last_event_id,$2),
            #| batch_thread_id=NULL,batch_first_event_id=NULL,batch_last_event_id=NULL,
            #| attempts=0,next_attempt_at=NULL,last_error=$3,updated_at=now()
            #|WHERE channel_id=$1
          ),
          params=[servant.channel_id, batch.max_event_id, error],
        ),
      )
      Skipped
    } else {
      ignore(
        tx.execute(
          (
            #|UPDATE servant_consumers SET
            #| next_attempt_at=clock_timestamp()+make_interval(secs=>$2::int),
            #| last_error=$3,updated_at=now()
            #|WHERE channel_id=$1
          ),
          params=[servant.channel_id, retry_delay(attempt), error],
        ),
      )
      Retry
    }
  })
}
