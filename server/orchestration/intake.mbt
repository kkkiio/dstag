///|
pub(all) enum Addressed {
  Direct
  Mention
}

///|
pub(all) struct IntakeResult {
  event_id : Int64
  thread_id : Int64
  duplicate : Bool
}

///|
/// Records one admitted Source Event on its Thread. `event_key` must be
/// stable within the Source. Retries return the original IDs without scheduling another wakeup.
/// `occurred_at` is an ISO timestamp; omission uses the database clock.
pub async fn ingest(
  db : @database.DB,
  source_id~ : Int64,
  thread_key~ : String,
  event_key~ : String,
  content~ : String,
  is_human~ : Bool,
  actor~ : String? = None,
  addressed~ : Addressed? = None,
  occurred_at~ : String? = None,
  meta~ : Json = {},
  queues~ : @jobs.Queues? = None,
) -> IntakeResult {
  require_text(thread_key, "thread key")
  require_text(event_key, "event key")
  let event_alias = "event-\{source_id}-\{event_key}"
  let address : String? = match addressed {
    Some(Direct) => Some("direct")
    Some(Mention) => Some("mention")
    None => None
  }
  db.with_transaction(tx => {
    let channel : Int64 = match
      tx.query_opt("SELECT channel_id FROM sources WHERE id=$1", params=[
        source_id,
      ]) {
      Some(row) => row.get(0)
      None => raise InvalidInput("source")
    }
    let thread = tx.query_opt(
      (
        #|INSERT INTO threads (source_id, alias, external_key, last_event_at)
        #|VALUES ($1, 'thread-' || gen_random_uuid(), $2, COALESCE($3::text::timestamptz, now()))
        #|ON CONFLICT (source_id, external_key) DO UPDATE
        #|SET last_event_at = GREATEST(threads.last_event_at, EXCLUDED.last_event_at),
        #|    updated_at = now()
        #|WHERE threads.status = 'active' RETURNING id
      ),
      params=[source_id, thread_key, occurred_at],
    )
    guard thread is Some(thread) else { raise InactiveThread }
    let thread_id : Int64 = thread.get(0)
    let insert = tx.query_opt(
      (
        #|INSERT INTO events (channel_id,thread_id,kind,source_id,alias,actor,is_human,addressed,
        #|                    occurred_at,content_snapshot,meta)
        #|VALUES ($1,$2,'source_event',$3,$4,$5,$6,$7,COALESCE($8::text::timestamptz,now()),$9,$10::text::jsonb)
        #|ON CONFLICT (alias) DO NOTHING RETURNING id
      ),
      params=[
        channel,
        thread_id,
        source_id,
        event_alias,
        actor,
        is_human,
        address,
        occurred_at,
        content,
        meta.stringify(),
      ],
    )
    let event_id : Int64 = match insert {
      Some(row) => row.get(0)
      None => {
        let previous =
          #|SELECT id,thread_id FROM events WHERE source_id=$1 AND alias=$2
        let row = tx.query_one(previous, params=[source_id, event_alias])
        return { event_id: row.get(0), thread_id: row.get(1), duplicate: true, }
      }
    }
    let explicit = is_human && addressed is Some(_)
    let wake =
      #|SELECT COALESCE((c.config->>'servant_enabled')::boolean,true),
      #| th.muted_until IS NOT NULL AND th.muted_until > now(),
      #| EXISTS(SELECT 1 FROM events prev WHERE prev.thread_id=th.id
      #|   AND prev.id<>$2 AND prev.is_human AND prev.addressed IS NOT NULL)
      #|FROM threads th JOIN sources s ON s.id=th.source_id
      #|JOIN channels c ON c.id=s.channel_id WHERE th.id=$1
    let wake_row = tx.query_one(wake, params=[thread_id, event_id])
    let enabled : Bool = wake_row.get(0)
    let muted : Bool = wake_row.get(1)
    let has_addressed : Bool = wake_row.get(2)
    if explicit && muted {
      ignore(
        tx.execute("UPDATE threads SET muted_until=NULL WHERE id=$1", params=[
          thread_id,
        ]),
      )
    }
    if queues is Some(q) &&
      enabled &&
      (explicit || has_addressed) &&
      (explicit || !muted) {
      if explicit {
        ignore(@jobs.evaluate.enqueue(q.tasks, tx, args=thread_id))
      } else {
        let due : Int64 = tx
          .query_one(
            "SELECT ceil(extract(epoch from clock_timestamp() + interval '3 seconds') * 1000)::bigint",
          )
          .get(0)
        ignore(
          @jobs.evaluate.enqueue(q.tasks, tx, args=thread_id, run_after=due),
        )
      }
    }
    { event_id, thread_id, duplicate: false, }
  })
}
