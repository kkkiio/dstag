///|
/// Creates a Ticket for an Event, or returns the existing Ticket on replay.
async fn accept(
  tx : @database.Transaction,
  servant : Servant,
  event_id : Int64,
  title : String,
  brief : String,
  worker_name : String?,
) -> (Int64, Int64?, Bool) {
  match
    tx.query_opt("SELECT id FROM tickets WHERE origin_event_id=$1", params=[
      event_id,
    ]) {
    Some(row) => {
      let ticket : Int64 = row.get(0)
      let assignment : Int64? = match
        tx.query_opt(
          "SELECT id FROM assignments WHERE ticket_id=$1 ORDER BY id DESC LIMIT 1",
          params=[ticket],
        ) {
        Some(a) => Some(a.get(0))
        None => None
      }
      return (ticket, assignment, false)
    }
    None => ()
  }
  let ticket : Int64 = tx
    .query_one(
      (
        #|INSERT INTO tickets(channel_id,origin_event_id,alias,title,brief)
        #|VALUES($1,$2,$5,$3,$4) RETURNING id
      ),
      params=[
        servant.channel_id,
        event_id,
        title,
        brief,
        "ticket-" + event_id.to_string(),
      ],
    )
    .get(0)
  let create_assignment =
    #|INSERT INTO assignments(ticket_id,alias,worker_name,worker_snapshot)
    #|SELECT id,'assignment-'||id||'-1',g.worker_name,g.snapshot
    #|FROM tickets t
    #|JOIN channel_workers w ON w.channel_id=t.channel_id
    #|JOIN channel_worker_grants g ON g.channel_id=t.channel_id AND g.enabled
    #|AND g.worker_name=COALESCE($2::text,CASE WHEN cardinality(w.enabled)=1 THEN w.enabled[1] END)
    #|WHERE t.id=$1 RETURNING id
  let assignment : Int64 = match
    tx.query_opt(create_assignment, params=[ticket, worker_name]) {
    Some(row) => row.get(0)
    None => raise InvalidInput("Worker not enabled in this Channel")
  }
  (ticket, Some(assignment), true)
}
