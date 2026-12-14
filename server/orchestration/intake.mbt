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
}

///|
/// Records one admitted Trigger on its primary Thread. `event_key` must be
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
  let trigger_alias = "trigger-\{source_id}-\{event_key}"
  let address : String? = match addressed {
    Some(Direct) => Some("direct")
    Some(Mention) => Some("mention")
    None => None
  }
  db.with_transaction(tx => {
    let insert =
      #|INSERT INTO triggers (channel_id, kind, source_id, alias, actor, is_human, addressed,
      #|                      occurred_at, content_snapshot, meta)
      #|SELECT channel_id,'source_event',id,$2,$3,$4,$5,COALESCE($6::text::timestamptz,now()),$7,$8::text::jsonb
      #|FROM sources WHERE id=$1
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
    let explicit = is_human && addressed is Some(_)
    let schedule =
      #|WITH target AS (
      #| SELECT t.id,t.channel_id,
      #| CASE WHEN $3 THEN clock_timestamp()
      #| WHEN th.muted_until > now() THEN NULL
      #| WHEN EXISTS (SELECT 1 FROM thread_subscriptions sub JOIN tickets k ON k.id=sub.ticket_id
      #|   WHERE sub.thread_id=th.id AND sub.dropped_at IS NULL AND k.status='open')
      #| OR EXISTS (SELECT 1 FROM trigger_threads tt JOIN triggers prev ON prev.id=tt.trigger_id
      #|   WHERE tt.thread_id=th.id AND prev.id<>t.id AND prev.addressed IS NOT NULL AND prev.is_human
      #|   AND prev.available_at IS NOT NULL AND NOT EXISTS (
      #|     SELECT 1 FROM eval_triggers et JOIN evals e ON et.eval_id=e.id
      #|     WHERE et.trigger_id=prev.id AND et.requeued_at IS NULL AND e.status<>'active'))
      #| THEN coalesce((
      #|   SELECT min(prev.available_at) FROM trigger_threads tt JOIN triggers prev ON prev.id=tt.trigger_id
      #|   WHERE tt.thread_id=th.id AND tt.is_primary AND prev.available_at>clock_timestamp()
      #| ),clock_timestamp()+interval '3 seconds') END AS due
      #| FROM triggers t JOIN threads th ON th.id=$2 JOIN channels c ON c.id=t.channel_id
      #| WHERE t.id=$1 AND COALESCE((c.config->>'router_enabled')::boolean,true)
      #|)
      #|UPDATE triggers t SET available_at=target.due FROM target WHERE t.id=target.id AND target.due IS NOT NULL
      #|RETURNING t.channel_id,ceil(extract(epoch from t.available_at)*1000)::bigint
    if explicit {
      let flush =
        #|UPDATE triggers t SET available_at=clock_timestamp() FROM trigger_threads tt
        #|WHERE tt.trigger_id=t.id AND tt.thread_id=$1 AND tt.is_primary AND t.available_at>clock_timestamp()
      ignore(tx.execute(flush, params=[thread_id]))
      ignore(
        tx.execute("UPDATE threads SET muted_until=NULL WHERE id=$1", params=[
          thread_id,
        ]),
      )
    }
    if tx.query_opt(schedule, params=[trigger_id, thread_id, explicit])
      is Some(wake) &&
      queues is Some(q) {
      let channel : Int64 = wake.get(0)
      if explicit {
        ignore(@jobs.evaluate.enqueue(q.router, tx, args=channel))
      } else {
        ignore(
          @jobs.evaluate.enqueue(
            q.router,
            tx,
            args=channel,
            run_after=(wake.get(1) : Int64),
          ),
        )
      }
    }
    { trigger_id, thread_id, duplicate: false, }
  })
}
