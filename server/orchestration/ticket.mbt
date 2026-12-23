///|
async fn accept(
  tx : @database.Transaction,
  router : Router,
  decision_id : Int64,
  title : String,
  worker_name : String?,
) -> (Int64, Int64) {
  let create =
    #|WITH authorization_row AS (
    #| INSERT INTO mandates(decision_id,policy_version,strength,scope,actor,basis)
    #| SELECT d.id,d.policy_version,d.strength,t.content_snapshot,t.actor,
    #| jsonb_build_object('thread_id',d.thread_id,'trigger_ids',jsonb_build_array(t.id))
    #| FROM decisions d JOIN triggers t ON t.id=d.primary_trigger_id WHERE d.id=$1 RETURNING id
    #|), ticket AS (
    #| INSERT INTO tickets(channel_id,decision_id,mandate_id,origin_thread_id,origin_trigger_id,alias,title)
    #| SELECT $2,d.id,m.id,d.thread_id,d.primary_trigger_id,'ticket-'||d.id,$3
    #| FROM decisions d CROSS JOIN authorization_row m WHERE d.id=$1 RETURNING id
    #|)
    #|INSERT INTO assignments(ticket_id,alias,worker_name,worker_snapshot)
    #|SELECT id,'assignment-'||id||'-1',g.worker_name,g.snapshot
    #|FROM ticket JOIN channel_workers w ON w.channel_id=$2
    #|JOIN channel_worker_grants g ON g.channel_id=$2 AND g.enabled
    #|AND g.worker_name=COALESCE($4::text,CASE WHEN cardinality(w.enabled)=1 THEN w.enabled[1] END) RETURNING ticket_id,id
  guard tx.query_opt(create, params=[
      decision_id,
      router.channel_id,
      title,
      worker_name,
    ])
    is Some(row) else {
    raise InvalidInput("Worker not enabled in this Channel")
  }
  (row.get(0), row.get(1))
}

///|
async fn delegate(
  tx : @database.Transaction,
  ticket : Int64,
  decision : Int64,
  kind : String,
) -> Unit {
  let subscribe =
    #|INSERT INTO thread_subscriptions(thread_id,ticket_id,kind)
    #|SELECT thread_id,$1,$3 FROM decisions WHERE id=$2
    #|ON CONFLICT(thread_id,ticket_id) DO UPDATE SET dropped_at=NULL,drop_reason=NULL
  ignore(tx.execute(subscribe, params=[ticket, decision, kind]))
  let input =
    #|INSERT INTO inputs(ticket_id,decision_id,kind,trigger_id,is_human)
    #|SELECT $1,d.id,'trigger',t.id,t.is_human FROM decisions d
    #|JOIN triggers t ON t.id=d.primary_trigger_id WHERE d.id=$2
    #|ON CONFLICT(ticket_id,trigger_id) WHERE trigger_id IS NOT NULL DO NOTHING
  ignore(tx.execute(input, params=[ticket, decision]))
}
