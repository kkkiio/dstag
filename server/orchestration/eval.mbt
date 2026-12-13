///|
pub(all) struct Trigger {
  id : Int64
  actor : String?
  is_human : Bool
  addressed : Addressed?
  content : String
  occurred_at : String
}

///|
pub(all) enum Strength {
  Explicit
  Inferred
}

///|
pub(all) struct Eval {
  id : Int64
  thread_id : Int64
  source_id : Int64
  primary_trigger_id : Int64
  strength : Strength
  policy_version : String
  triggers : Array[Trigger]
}

///|
async fn lock_thread(
  tx : @database.Transaction,
  router : Router,
  thread_id : Int64,
) -> Int64 {
  let sql =
    #|SELECT th.source_id FROM threads th JOIN sources s ON s.id = th.source_id
    #|WHERE th.id = $1 AND s.channel_id = $2 AND th.status = 'active'
    #|FOR UPDATE OF th
  guard tx.query_opt(sql, params=[thread_id, router.channel_id]) is Some(row) else {
    raise InactiveThread
  }
  row.get(0)
}

///|
fn decode_trigger(row : @database.Row) -> Trigger raise {
  let addressed : String? = row.get(3)
  {
    id: row.get(0),
    actor: row.get(1),
    is_human: row.get(2),
    addressed: match addressed {
      Some("direct") => Some(Direct)
      Some("mention") => Some(Mention)
      _ => None
    },
    content: row.get(4),
    occurred_at: row.get(5),
  }
}

///|
/// Freezes up to `limit` pending Triggers or resumes this Router's existing
/// batch without adding arrivals. A new Router, changed policy or expired
/// deadline requeues the old batch. Returns None when there is no pending work.
/// The server must serialize prompts for a given Router.
pub async fn begin_eval(
  db : @database.DB,
  router : Router,
  thread_id~ : Int64,
  policy_version~ : String,
  limit~ : Int32 = 32,
) -> Eval? {
  require_text(policy_version, "policy version")
  guard limit > 0 else { raise InvalidInput("limit") }
  db.with_transaction(tx => {
    lock_router(tx, router)
    let source_id = lock_thread(tx, router, thread_id)
    let invalidate =
      #|WITH stale AS (
      #|  UPDATE evals
      #|  SET status = CASE WHEN deadline <= now() THEN 'expired' ELSE 'cancelled' END,
      #|      completed_at = now()
      #|  WHERE thread_id = $1 AND status = 'active'
      #|    AND (router_session_id IS DISTINCT FROM $2 OR policy_version <> $3 OR deadline <= now())
      #|  RETURNING id
      #|)
      #|UPDATE eval_triggers SET requeued_at = now()
      #|WHERE eval_id IN (SELECT id FROM stale) AND requeued_at IS NULL
    ignore(
      tx.execute(invalidate, params=[
        thread_id,
        router.session_id,
        policy_version,
      ]),
    )
    let active =
      #|SELECT id, primary_trigger_id, strength
      #|FROM evals WHERE thread_id = $1 AND status = 'active' FOR UPDATE
    if tx.query_opt(active, params=[thread_id]) is Some(row) {
      let id : Int64 = row.get(0)
      let batch =
        #|SELECT t.id, t.actor, t.is_human, t.addressed, t.content_snapshot, t.occurred_at::text
        #|FROM eval_triggers et JOIN triggers t ON t.id = et.trigger_id
        #|WHERE et.eval_id = $1 AND et.requeued_at IS NULL ORDER BY t.occurred_at, t.id
      let triggers = tx.query_all(batch, params=[id]).map(decode_trigger)
      let strength : Strength = if (row.get(2) : String) == "explicit" {
        Explicit
      } else {
        Inferred
      }
      return Some({
        id,
        thread_id,
        source_id,
        primary_trigger_id: row.get(1),
        strength,
        policy_version,
        triggers,
      })
    }
    let pending =
      #|SELECT t.id, t.actor, t.is_human, t.addressed, t.content_snapshot, t.occurred_at::text
      #|FROM trigger_threads tt JOIN triggers t ON t.id = tt.trigger_id
      #|WHERE tt.thread_id = $1 AND tt.is_primary
      #|  AND NOT EXISTS (SELECT 1 FROM eval_triggers et WHERE et.trigger_id = t.id AND et.requeued_at IS NULL)
      #|  AND NOT EXISTS (SELECT 1 FROM inputs i WHERE i.trigger_id = t.id AND i.kind = 'trigger')
      #|ORDER BY t.occurred_at, t.id LIMIT $2::int
    let triggers = tx
      .query_all(pending, params=[thread_id, limit])
      .map(decode_trigger)
    guard !triggers.is_empty() else { return None }
    let explicit = triggers
      .iter()
      .find_first(t => t.is_human && t.addressed is Some(_))
    let primary = explicit.unwrap_or(triggers[0])
    let strength : Strength = if explicit is Some(_) {
      Explicit
    } else {
      Inferred
    }
    let insert =
      #|INSERT INTO evals (thread_id, router_session_id, primary_trigger_id,
      #|                   strength, actor, policy_version)
      #|VALUES ($1, $2, $3, $4, $5, $6) RETURNING id
    let kind = if explicit is Some(_) { "explicit" } else { "inferred" }
    let id : Int64 = tx
      .query_one(insert, params=[
        thread_id,
        router.session_id,
        primary.id,
        kind,
        primary.actor,
        policy_version,
      ])
      .get(0)
    let bind =
      #|INSERT INTO eval_triggers (eval_id, trigger_id)
      #|SELECT $1, unnest(string_to_array($2, ',')::bigint[])
    ignore(
      tx.execute(bind, params=[
        id,
        triggers.map(t => t.id.to_string()).join(","),
      ]),
    )
    Some({
      id,
      thread_id,
      source_id,
      primary_trigger_id: primary.id,
      strength,
      policy_version,
      triggers,
    })
  })
}
