///|
/// Independent queues let Chat accept new messages during long agent turns.
pub(all) struct Queues {
  router : &@tasks.DBTaskBackend
  worker : &@tasks.DBTaskBackend
}

///|
/// A wakeup for one Channel. The database owns the pending batch.
pub let evaluate : @tasks.Task[Int64] = {
  name: "router.evaluate",
  max_attempts: 8,
}

///|
/// A wakeup for the current Assignment of one Ticket.
pub let dispatch : @tasks.Task[Int64] = {
  name: "worker.dispatch",
  max_attempts: 8,
}

///|
/// Serialize a Router or Ticket across processes on a reserved PostgreSQL
/// connection. A busy key schedules another delivery without consuming retries.
pub async fn serialized(
  db : @database.DB,
  key : Int64,
  queue : &@tasks.DBTaskBackend,
  task : @tasks.Task[Int64],
  id : Int64,
  run : async () -> Unit,
) -> Unit {
  db.with_conn(conn => {
    let acquired : Bool = conn
      .query_one("SELECT pg_try_advisory_lock($1::bigint)", params=[key])
      .get(0)
    if !acquired {
      db.with_transaction(tx => {
        ignore(
          task.enqueue(
            queue,
            tx,
            args=id,
            run_after=@env.now().reinterpret_as_int64() + 1000,
          ),
        )
      })
      return
    }
    defer @async.protect_from_cancel(() => {
      ignore(
        conn.query_one("SELECT pg_advisory_unlock($1::bigint)", params=[key]),
      )
    })
    run()
  })
}
