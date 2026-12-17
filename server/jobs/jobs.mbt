///|
/// Queue for Chat message ingestion tasks.
pub let chat_queue : String = "chat"

///|
/// Queue for Router evaluation tasks.
pub let router_queue : String = "router"

///|
/// Queue for dispatch tasks that have no active Worker assignment.
pub let worker_fallback_queue : String = "worker"

///|
/// Returns the queue name for dispatch tasks owned by one Worker name.
pub fn worker_queue(worker_name : String) -> String {
  "worker:" + worker_name
}

///|
/// Shared task backend for Chat, Router and Worker queues.
pub(all) struct Queues {
  tasks : &@tasks.DBTaskBackend
}

///|
/// A wakeup for one Channel. The database owns the pending batch.
pub let evaluate : @tasks.Task[Int64] = {
  name: "router.evaluate",
  queue_name: "router",
  max_attempts: 8,
}

///|
/// A wakeup for the current Assignment of one Ticket.
pub let dispatch : @tasks.Task[Int64] = {
  name: "worker.dispatch",
  queue_name: "worker",
  max_attempts: 8,
}

///|
/// Serialize a Router or Ticket across processes on a reserved PostgreSQL
/// connection. A busy key schedules another delivery on the same queue
/// without consuming retries.
pub async fn serialized(
  db : @database.DB,
  key : Int64,
  queue : &@tasks.DBTaskBackend,
  task : @tasks.Task[Int64],
  id : Int64,
  queue_name~ : String,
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
            queue_name~,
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
