///|
fn required(key : String) -> String raise {
  guard @env.get_env_var(key) is Some(s) && !s.trim().is_empty() else {
    fail("Missing \{key}")
  }
  s
}

///|
async fn add_user(db : @database.DB, auth : @auth.Auth) -> Unit {
  let email = required("DS_EMAIL").trim().to_owned().to_lower()
  let password = required("DS_PASSWORD")
  guard password.length() >= 12 else {
    fail("DS_PASSWORD must have at least 12 characters")
  }
  let name = @env.get_env_var("DS_NAME").unwrap_or(email)
  let sql =
    #|INSERT INTO "user"(id,name,email,"emailVerified")
    #|VALUES (gen_random_uuid()::text,$1,$2,false) RETURNING id
  let user : String = db.query_one(sql, params=[name, email]).get(0)
  auth.set_password(user, identifier=email, password~)
}

///|
/// Start the API and configured consumers or run the requested setup command.
/// The caller supplies the model and worker provider. Omitted services stay offline.
pub async fn run(
  llm~ : &@agent_loop.LLM? = None,
  cloud~ : &@worker_scheduler.Agent? = None,
) -> Unit {
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(required("DATABASE_URL"))
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    let auth = @auth.Auth(@pg_auth.PostgresCredentialStore(db))
    match @env.args().last() {
      Some("init") => {
        let core = @fs.read_file("../migrations/dstag/schema.sql").text()
        let chat = @fs.read_file("../migrations/dschat/schema.sql").text()
        db.with_transaction(tx => {
          tx.batch_execute("SELECT pg_advisory_xact_lock(0)")
          tx.batch_execute(core)
          tx.batch_execute(chat)
        })
      }
      Some("add-user") => add_user(db, auth)
      _ => {
        let identity = @channels.RouterName::parse(
          @env.get_env_var("DS_ROUTER_NAME").unwrap_or(
            @channels.default_router.handle,
          ),
        ) catch {
          _ =>
            fail(
              "DS_ROUTER_NAME must contain only letters, digits and underscores without @",
            )
        }
        let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
        let router_queue = @pg_tasks.PostgresTaskBackend::new(
          db,
          table="router_tasks",
        )
        let worker_queue = @pg_tasks.PostgresTaskBackend::new(
          db,
          table="worker_tasks",
        )
        let queues : @jobs.Queues = {
          router: router_queue,
          worker: worker_queue,
        }
        let worker = @tasks.Worker::new(store=queue, tasks=[
          @dschat.handler(
            db,
            queues=if llm is Some(_) || cloud is Some(_) {
              Some(queues)
            } else {
              None
            },
          ),
        ])
        if llm is Some(llm) {
          let routing = @tasks.Worker::new(store=router_queue, tasks=[
            @router_agent.handler(db, queues, llm, identity~),
          ])
          group.spawn_bg(no_wait=true, () => routing.run())
        }
        if cloud is Some(cloud) {
          let scheduler = @tasks.Worker::new(store=worker_queue, tasks=[
            @worker_scheduler.handler(db, queues, cloud),
          ])
          group.spawn_bg(no_wait=true, () => scheduler.run())
        }
        let app = @api.app(
          db,
          auth,
          queue,
          identity~,
          team_name=@env.get_env_var("DS_TEAM_NAME").unwrap_or("DS Chat"),
          secure=@env.get_env_var("DS_LOCAL_HTTP") != Some("1"),
        )
        defer app.close()
        let port = @string.parse_uint(
          @env.get_env_var("DS_PORT").unwrap_or("3000"),
        )
        guard port <= 65535 else { fail("Invalid DS_PORT") }
        let host = @env.get_env_var("DS_HOST").unwrap_or("127.0.0.1")
        let listener = @moonback.listen(host~, port=port.to_uint16())
        group.spawn_bg(no_wait=true, () => worker.run())
        group.spawn_bg(no_wait=true, () => {
          while true {
            @dschat.deliver(db) catch {
              err => {
                if @async.is_being_cancelled() {
                  raise err
                }
                @slog.warn(
                  "Chat delivery failed; retrying",
                  category="dstag.outbox",
                )
                @async.sleep(4000)
              }
            }
            @async.sleep(1000)
          }
        })
        println("DS Chat API: http://\{host}:\{listener.addr.port()}")
        app.serve(listener)
      }
    }
  })
}
