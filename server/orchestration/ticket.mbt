///|
async fn accept(
  tx : @database.Transaction,
  router : Router,
  decision_id : Int64,
  title : String,
) -> (Int64, Int64) {
  let create =
    #|WITH authorization_row AS (
    #|  INSERT INTO mandates (decision_id, policy_version, strength, scope, actor, basis)
    #|  SELECT d.id, d.policy_version, d.strength, tr.content_snapshot, e.actor,
    #|    e.basis || jsonb_build_object('thread_id', e.thread_id, 'trigger_ids',
    #|      (SELECT jsonb_agg(et.trigger_id ORDER BY t.occurred_at, t.id)
    #|       FROM eval_triggers et JOIN triggers t ON t.id = et.trigger_id
    #|       WHERE et.eval_id = e.id AND et.requeued_at IS NULL))
    #|  FROM decisions d JOIN evals e ON e.id = d.eval_id
    #|  JOIN triggers tr ON tr.id = e.primary_trigger_id WHERE d.id = $1
    #|  RETURNING id, decision_id
    #|), ticket AS (
    #|  INSERT INTO tickets (channel_id, decision_id, mandate_id, origin_thread_id,
    #|                       origin_trigger_id, alias, title)
    #|  SELECT $2, d.id, m.id, e.thread_id, e.primary_trigger_id, 'ticket-' || d.id, $3
    #|  FROM authorization_row m JOIN decisions d ON d.id = m.decision_id
    #|  JOIN evals e ON e.id = d.eval_id RETURNING id
    #|)
    #|INSERT INTO assignments (ticket_id, alias)
    #|SELECT id, 'assignment-' || id || '-1' FROM ticket RETURNING ticket_id, id
  let row = tx.query_one(create, params=[decision_id, router.channel_id, title])
  (row.get(0), row.get(1))
}

///|
async fn subscribe(
  tx : @database.Transaction,
  thread_id : Int64,
  ticket_id : Int64,
  eval_id : Int64,
) -> Unit {
  let subscription =
    #|INSERT INTO thread_subscriptions (thread_id, ticket_id) VALUES ($1, $2)
    #|ON CONFLICT (thread_id, ticket_id) DO UPDATE
    #|SET dropped_at = NULL, drop_reason = NULL, is_context = false
  ignore(tx.execute(subscription, params=[thread_id, ticket_id]))
  let initial =
    #|INSERT INTO inputs (ticket_id, kind, trigger_id, is_human)
    #|SELECT $1, 'trigger', t.id, t.is_human
    #|FROM eval_triggers et JOIN triggers t ON t.id = et.trigger_id
    #|WHERE et.eval_id = $2 AND et.requeued_at IS NULL ORDER BY t.occurred_at, t.id
  ignore(tx.execute(initial, params=[ticket_id, eval_id]))
  ignore(fanout(tx, thread_id, None))
}
