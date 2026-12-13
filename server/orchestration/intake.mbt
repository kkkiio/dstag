///|
pub(all) enum Addressed {
  Direct
  Mention
}

///|
pub(all) struct IntakeResult {
  trigger_id : Int64
  thread_id : Int64
  duplicate : Bool
  inputs_created : Int32
}

///|
/// Records one admitted Trigger on its primary Thread. `event_key` must be
/// stable within the Source. Retries return the original IDs without fanout.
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
  let trigger_alias = "trigger-\{source_id}-\{event_key}"
  let address : String? = match addressed {
    Some(Direct) => Some("direct")
    Some(Mention) => Some("mention")
    None => None
  }
  db.with_transaction(tx => {
    let insert =
      #|INSERT INTO triggers (source_id, alias, actor, is_human, addressed,
      #|                      occurred_at, content_snapshot, meta)
      #|VALUES ($1, $2, $3, $4, $5, COALESCE($6::text::timestamptz, now()), $7, $8::text::jsonb)
      #|ON CONFLICT (alias) DO NOTHING RETURNING id
    let row = tx.query_opt(insert, params=[
      source_id,
      trigger_alias,
      actor,
      is_human,
      address,
      occurred_at,
      content,
      meta.stringify(),
    ])
    guard row is Some(row) else {
      let lookup =
        #|SELECT t.id, tt.thread_id FROM triggers t
        #|JOIN trigger_threads tt ON tt.trigger_id = t.id AND tt.is_primary
        #|WHERE t.source_id = $1 AND t.alias = $2
      let previous = tx.query_one(lookup, params=[source_id, trigger_alias])
      return {
        trigger_id: previous.get(0),
        thread_id: previous.get(1),
        duplicate: true,
        inputs_created: 0,
      }
    }
    let trigger_id : Int64 = row.get(0)
    let upsert =
      #|INSERT INTO threads (source_id, alias, external_key, last_trigger_at)
      #|SELECT source_id, 'thread-' || gen_random_uuid(), $2, occurred_at
      #|FROM triggers WHERE id = $1
      #|ON CONFLICT (source_id, external_key) DO UPDATE
      #|SET last_trigger_at = GREATEST(threads.last_trigger_at, EXCLUDED.last_trigger_at),
      #|    updated_at = now()
      #|WHERE threads.status = 'active' RETURNING id
    guard tx.query_opt(upsert, params=[trigger_id, thread_key]) is Some(thread) else {
      raise InactiveThread
    }
    let thread_id : Int64 = thread.get(0)
    ignore(
      tx.execute(
        "INSERT INTO trigger_threads (trigger_id, thread_id, is_primary) VALUES ($1, $2, true)",
        params=[trigger_id, thread_id],
      ),
    )
    let inputs_created = fanout(tx, thread_id, Some(trigger_id), queues~)
    if queues is Some(q) &&
      inputs_created == 0 &&
      is_human &&
      addressed is Some(_) {
      ignore(@jobs.evaluate.enqueue(q.router, tx, args=thread_id))
    }
    { trigger_id, thread_id, duplicate: false, inputs_created, }
  })
}

///|
async fn fanout(
  tx : @database.Transaction,
  thread_id : Int64,
  trigger_id : Int64?,
  queues~ : @jobs.Queues? = None,
) -> Int32 {
  let sql =
    #|WITH subscribers AS (
    #|  SELECT t.id, sub.is_context FROM thread_subscriptions sub
    #|  JOIN tickets t ON t.id = sub.ticket_id
    #|  JOIN threads th ON th.id = sub.thread_id
    #|  JOIN sources s ON s.id = th.source_id AND s.channel_id = t.channel_id
    #|  WHERE sub.thread_id = $1 AND sub.dropped_at IS NULL AND t.status = 'open'
    #|  ORDER BY t.id FOR SHARE OF t
    #|)
    #|INSERT INTO inputs (ticket_id, kind, trigger_id, is_human, is_context)
    #|SELECT sub.id, 'trigger', tr.id, tr.is_human, sub.is_context
    #|FROM subscribers sub CROSS JOIN trigger_threads tt
    #|JOIN triggers tr ON tr.id = tt.trigger_id
    #|WHERE tt.thread_id = $1 AND tt.is_primary
    #|  AND ($2::bigint IS NULL OR tr.id = $2)
    #|  AND NOT EXISTS (SELECT 1 FROM eval_triggers et WHERE et.trigger_id = tr.id AND et.requeued_at IS NULL)
    #|  AND NOT EXISTS (SELECT 1 FROM inputs i WHERE i.trigger_id = tr.id AND i.kind = 'trigger')
    #|ORDER BY tr.occurred_at, tr.id, sub.id RETURNING ticket_id
  let rows = tx.query_all(sql, params=[thread_id, trigger_id])
  if queues is Some(q) {
    let tickets : Set[Int64] = Set([])
    for row in rows {
      tickets.insert(row.get(0))
    }
    for ticket in tickets {
      ignore(@jobs.dispatch.enqueue(q.worker, tx, args=ticket))
    }
  }
  rows.length()
}
