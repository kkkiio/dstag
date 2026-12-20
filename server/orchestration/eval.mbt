///|
pub(all) struct Trigger {
  id : Int64
  kind : String
  thread_id : Int64?
  ticket_id : Int64?
  assignment_id : Int64?
  request_id : Int64?
  actor : String?
  is_human : Bool
  addressed : Addressed?
  content : String
  occurred_at : String
  message_id : String?
}

///|
/// Explicit human requests and Worker outcomes need a recorded disposition.
pub fn Trigger::required(self : Trigger) -> Bool {
  (self.is_human && self.addressed is Some(_)) || self.assignment_id is Some(_)
}

///|
pub(all) struct Eval {
  id : Int64
  channel_id : Int64
  thread_id : Int64
  policy_version : String
  triggers : Array[Trigger]
}

///|
async fn lock_thread(
  tx : @database.Transaction,
  router : Router,
  thread_id : Int64,
) -> Unit {
  let sql =
    #|SELECT th.id FROM threads th JOIN sources s ON s.id=th.source_id
    #|WHERE th.id=$1 AND s.channel_id=$2 AND th.status='active' FOR UPDATE OF th
  guard tx.query_opt(sql, params=[thread_id, router.channel_id]) is Some(_) else {
    raise InactiveThread
  }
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
    kind: row.get(6),
    thread_id: row.get(7),
    ticket_id: row.get(8),
    assignment_id: row.get(9),
    request_id: row.get(10),
    message_id: row.get(11),
  }
}

///|
/// Freeze a Thread batch or resume the undecided portion of its active Eval.
/// Without `thread_id`, selects the earliest active Eval or due Thread in the Channel.
/// A changed policy or session releases only unhandled Triggers for reassessment.
/// The caller serializes prompts for the Channel and finishes the Eval after the loop exits.
pub async fn begin_eval(
  db : @database.DB,
  router : Router,
  policy_version~ : String,
  thread_id~ : Int64? = None,
  limit~ : Int32 = 32,
) -> Eval? {
  require_text(policy_version, "policy version")
  guard limit > 0 else { raise InvalidInput("limit") }
  db.with_transaction(tx => {
    lock_router(tx, router)
    let channel = router.channel_id
    ignore(
      tx.query_one("SELECT id FROM channels WHERE id=$1 FOR UPDATE", params=[
        channel,
      ]),
    )
    let invalidate =
      #|WITH stale AS (
      #| UPDATE evals SET status='cancelled',completed_at=now()
      #| WHERE channel_id=$1 AND status='active' AND (router_session_id<>$2 OR policy_version<>$3)
      #| RETURNING id)
      #|UPDATE eval_triggers et SET requeued_at=now() WHERE eval_id IN (SELECT id FROM stale)
      #| AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.primary_trigger_id=et.trigger_id)
    ignore(
      tx.execute(invalidate, params=[channel, router.session_id, policy_version]),
    )
    let target : Int64? = match thread_id {
      Some(id) => {
        guard tx.query_opt(
            (
              #|SELECT th.id FROM threads th JOIN sources s ON s.id=th.source_id
              #|WHERE th.id=$1 AND s.channel_id=$2 AND th.status='active' FOR UPDATE OF th
            ),
            params=[id, channel],
          )
          is Some(_) else {
          raise InactiveThread
        }
        Some(id)
      }
      None =>
        match
          tx.query_opt(
            "SELECT thread_id FROM evals WHERE channel_id=$1 AND status='active' ORDER BY started_at,id LIMIT 1",
            params=[channel],
          ) {
          Some(row) => {
            let id : Int64 = row.get(0)
            Some(id)
          }
          None => {
            let due =
              #|SELECT tt.thread_id FROM triggers t
              #|JOIN trigger_threads tt ON tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary
              #|JOIN threads th ON th.id=tt.thread_id
              #|JOIN sources s ON s.id=th.source_id
              #|WHERE t.channel_id=$1 AND s.channel_id=$1 AND th.status='active'
              #|AND t.available_at<=clock_timestamp()
              #|AND NOT EXISTS (SELECT 1 FROM eval_triggers et WHERE et.trigger_id=t.id AND et.requeued_at IS NULL)
              #|ORDER BY t.available_at,t.id LIMIT 1
            match tx.query_opt(due, params=[channel]) {
              Some(row) => {
                let id : Int64 = row.get(0)
                Some(id)
              }
              None => None
            }
          }
        }
    }
    guard target is Some(thread_id) else { return None }
    let existing = tx.query_opt(
      "SELECT id,policy_version FROM evals WHERE channel_id=$1 AND thread_id=$2 AND status='active' FOR UPDATE",
      params=[channel, thread_id],
    )
    let (id, eval_policy_version) : (Int64, String) = match existing {
      Some(row) => (row.get(0), row.get(1))
      None => {
        let start =
          #|WITH due AS MATERIALIZED (
          #| SELECT t.id FROM triggers t
          #| JOIN trigger_threads tt ON tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary
          #| WHERE t.channel_id=$1 AND tt.thread_id=$2 AND t.available_at<=clock_timestamp()
          #| AND NOT EXISTS (SELECT 1 FROM eval_triggers et WHERE et.trigger_id=t.id AND et.requeued_at IS NULL)
          #| ORDER BY t.available_at,t.id LIMIT $4::int
          #|), batch AS (
          #| INSERT INTO evals(channel_id,thread_id,router_session_id,policy_version)
          #| SELECT $1,$2,$3,$5 WHERE EXISTS (SELECT 1 FROM due) RETURNING id,policy_version
          #|), frozen AS (
          #| INSERT INTO eval_triggers(eval_id,trigger_id) SELECT batch.id,due.id FROM batch CROSS JOIN due
          #|) SELECT id,policy_version FROM batch
        guard tx.query_opt(start, params=[
            channel,
            thread_id,
            router.session_id,
            limit,
            policy_version,
          ])
          is Some(row) else {
          return None
        }
        (row.get(0), row.get(1))
      }
    }
    let sql =
      #|SELECT t.id,t.actor,t.is_human,t.addressed,t.content_snapshot,t.occurred_at::text,
      #| t.kind,tt.thread_id,a.ticket_id,t.assignment_id,t.request_trigger_id,t.meta->>'message_id'
      #|FROM eval_triggers et JOIN triggers t ON t.id=et.trigger_id
      #|LEFT JOIN assignments a ON a.id=t.assignment_id
      #|LEFT JOIN trigger_threads tt ON tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary
      #|WHERE et.eval_id=$1 AND et.requeued_at IS NULL
      #|AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.primary_trigger_id=t.id)
      #|ORDER BY t.occurred_at,t.id
    let triggers = tx.query_all(sql, params=[id]).map(decode_trigger)
    Some({
      id,
      channel_id: channel,
      thread_id,
      policy_version: eval_policy_version,
      triggers,
    })
  })
}

///|
async fn lock_eval(
  tx : @database.Transaction,
  router : Router,
  id : Int64,
) -> Unit {
  lock_router(tx, router)
  let sql = "SELECT id FROM evals WHERE id=$1 AND channel_id=$2 AND router_session_id=$3 AND status='active' FOR UPDATE"
  guard tx.query_opt(sql, params=[id, router.channel_id, router.session_id])
    is Some(_) else {
    raise InactiveEval
  }
}

///|
/// Close a frozen batch and record unavailable only for unresolved required events.
/// Optional conversation can finish without a Decision. Committed actions survive retries.
/// On success, on_completed runs under the active Eval lock. Its writes commit or roll back with the Eval.
pub async fn finish_eval(
  db : @database.DB,
  router : Router,
  id : Int64,
  failed~ : Bool = false,
  on_completed~ : async (@database.Transaction) -> Unit = _ => (),
) -> Unit {
  db.with_transaction(tx => {
    lock_eval(tx, router, id)
    if !failed {
      on_completed(tx)
    }
    let missing =
      #|WITH inserted AS (
      #| INSERT INTO decisions(eval_id,primary_trigger_id,thread_id,kind,strength,policy_version,reason)
      #| SELECT e.id,t.id,tt.thread_id,'unavailable',
      #| CASE WHEN t.is_human THEN 'explicit' ELSE 'inferred' END,e.policy_version,jsonb_build_array($2::text)
      #| FROM evals e JOIN eval_triggers et ON et.eval_id=e.id JOIN triggers t ON t.id=et.trigger_id
      #| LEFT JOIN trigger_threads tt ON tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary
      #| WHERE e.id=$1 AND et.requeued_at IS NULL AND ((t.is_human AND t.addressed IS NOT NULL) OR t.assignment_id IS NOT NULL)
      #| ON CONFLICT(primary_trigger_id) DO NOTHING RETURNING id,primary_trigger_id
      #|) INSERT INTO decision_triggers SELECT id,primary_trigger_id FROM inserted
    ignore(
      tx.execute(missing, params=[
        id,
        if failed {
          "router_failed"
        } else {
          "missing_decision"
        },
      ]),
    )
    ignore(
      tx.execute("UPDATE evals SET status=$2,completed_at=now() WHERE id=$1", params=[
        id,
        if failed {
          "failed"
        } else {
          "completed"
        },
      ]),
    )
  })
}
