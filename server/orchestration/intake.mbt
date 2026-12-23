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
    let subscription_query =
      #|SELECT s.ticket_id,s.kind FROM thread_subscriptions s
      #|JOIN tickets k ON k.id=s.ticket_id
      #|WHERE s.thread_id=$1 AND s.dropped_at IS NULL AND k.status='open'
      #|ORDER BY s.ticket_id
      #|FOR UPDATE OF k
    let subscriptions = tx.query_all(subscription_query, params=[thread_id])
    let mut owned = false
    for subscription in subscriptions {
      let ticket : Int64 = subscription.get(0)
      let subscription_kind : String = subscription.get(1)
      let is_context = subscription_kind == "context"
      let is_owned = is_human && !is_context
      if is_owned {
        owned = true
      }
      let input_insert =
        #|INSERT INTO inputs(ticket_id,decision_id,kind,trigger_id,is_human,is_context)
        #|VALUES($1,NULL,'trigger',$2,$3,$4)
        #|ON CONFLICT(ticket_id,trigger_id) WHERE trigger_id IS NOT NULL
        #|DO UPDATE SET is_context=inputs.is_context
        #|RETURNING id
      let input : Int64 = tx
        .query_one(input_insert, params=[
          ticket, trigger_id, is_human, is_context,
        ])
        .get(0)
      let disposition_insert =
        #|INSERT INTO trigger_dispositions(trigger_id,ticket_id,subscription_kind,input_id,owned)
        #|VALUES($1,$2,$3,$4,$5)
        #|ON CONFLICT(trigger_id,ticket_id) DO UPDATE
        #|SET input_id=EXCLUDED.input_id,owned=EXCLUDED.owned
      ignore(
        tx.execute(disposition_insert, params=[
          trigger_id, ticket, subscription_kind, input, is_owned,
        ]),
      )
      if is_owned {
        let notice =
          #|INSERT INTO router_notices(channel_id,trigger_id,ticket_id)
          #|SELECT channel_id,$1,$2 FROM triggers WHERE id=$1
          #|ON CONFLICT(trigger_id,ticket_id) DO NOTHING
          #|RETURNING id
        ignore(tx.execute(notice, params=[trigger_id, ticket]))
      }
      if queues is Some(q) {
        let queue_name = match
          tx.query_opt(
            "SELECT worker_name FROM assignments WHERE ticket_id=$1 AND state IN ('pending','running') ORDER BY id DESC LIMIT 1",
            params=[ticket],
          ) {
          Some(row) => @jobs.worker_queue(row.get(0))
          None => @jobs.worker_fallback_queue
        }
        ignore(@jobs.dispatch.enqueue(q.tasks, tx, args=ticket, queue_name~))
      }
    }
    let explicit = is_human && addressed is Some(_)
    let schedule =
      #|WITH target AS (
      #| SELECT t.id,t.channel_id,
      #| CASE WHEN $4 THEN NULL
      #| WHEN $3 THEN clock_timestamp()
      #| WHEN th.muted_until > now() THEN NULL
      #| WHEN EXISTS (SELECT 1 FROM thread_subscriptions sub
      #|   WHERE sub.thread_id=th.id AND sub.dropped_at IS NULL)
      #| OR EXISTS (SELECT 1 FROM trigger_threads tt JOIN triggers prev ON prev.id=tt.trigger_id
      #|   WHERE tt.thread_id=th.id AND prev.id<>t.id AND prev.addressed IS NOT NULL AND prev.is_human)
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
    if tx.query_opt(schedule, params=[trigger_id, thread_id, explicit, owned])
      is Some(wake) &&
      queues is Some(q) {
      let channel : Int64 = wake.get(0)
      if explicit {
        ignore(@jobs.evaluate.enqueue(q.tasks, tx, args=channel))
      } else {
        ignore(
          @jobs.evaluate.enqueue(
            q.tasks,
            tx,
            args=channel,
            run_after=(wake.get(1) : Int64),
          ),
        )
      }
    } else if owned && queues is Some(q) {
      let channel : Int64 = tx
        .query_one("SELECT channel_id FROM triggers WHERE id=$1", params=[
          trigger_id,
        ])
        .get(0)
      ignore(@jobs.evaluate.enqueue(q.tasks, tx, args=channel))
    }
    { trigger_id, thread_id, duplicate: false, }
  })
}
