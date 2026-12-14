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
          if @env.get_env_var("DS_CREDENTIAL_KEY") is Some(_) {
            tx.batch_execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")
          }
          tx.batch_execute(core)
          tx.batch_execute(chat)
        })
      }
      Some("activate-user") => {
        let email = required("DS_EMAIL").trim().to_owned().to_lower()
        let name = @env.get_env_var("DS_NAME").unwrap_or(email)
        let origin = required("DS_PUBLIC_ORIGIN")
        let sql =
          #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES(gen_random_uuid()::text,$1,$2,true)
          #|ON CONFLICT(email) DO UPDATE SET email=excluded.email RETURNING id
        let user : String = db.query_one(sql, params=[name, email]).get(0)
        auth.bind_email(user, email~)
        let issue =
          #|WITH token AS (SELECT replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','') AS value),
          #|saved AS (INSERT INTO account_activations(digest,user_id,expires_at)
          #|SELECT sha256(convert_to(value,'UTF8')),$1,now()+interval '24 hours' FROM token
          #|ON CONFLICT(user_id) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at)
          #|SELECT value FROM token
        let token : String = db.query_one(issue, params=[user]).get(0)
        println(origin + "/#activate=" + token)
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
        let agents : Map[String, &@worker_scheduler.Agent] = Map([])
        if cloud is Some(agent) {
          agents["devin_cloud"] = agent
        }
        let key_secret = if @env.get_env_var("DS_SERVER_AGENT_URL") is Some(url) {
          let secret = required("DS_CREDENTIAL_KEY")
          guard secret.length() >= 32 else {
            fail("DS_CREDENTIAL_KEY is too short")
          }
          agents["server_agent"] = @server_agent.ServerAgent::{
            db,
            url,
            token: required("DS_SERVER_AGENT_TOKEN"),
            key_secret: secret,
          }
          Some(secret)
        } else {
          None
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
        if !agents.is_empty() {
          let scheduler = @tasks.Worker::new(store=worker_queue, tasks=[
            @worker_scheduler.handler(db, queues, agents),
          ])
          group.spawn_bg(no_wait=true, () => scheduler.run())
        }
        let app = @api.app(
          db,
          auth,
          queue,
          devin=cloud is Some(_),
          key_secret~,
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
