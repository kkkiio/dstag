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
  agents~ : Map[String, &@worker_scheduler.Agent] = {},
) -> Unit {
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(required("DATABASE_URL"))
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    let auth = @auth.Auth(@pg_auth.PostgresCredentialStore(db))
    match @env.args().last() {
      Some("init") => migrate(db)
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
        let servant_name = match @env.get_env_var("DS_SERVANT_NAME") {
          Some(value) if !value.trim().is_empty() => value
          _ =>
            @env.get_env_var("DS_ROUTER_NAME").unwrap_or(
              @channels.default_servant.handle,
            )
        }
        let identity = @channels.ServantName::parse(servant_name) catch {
          _ =>
            fail(
              "DS_SERVANT_NAME must contain only letters, digits and underscores without @",
            )
        }
        let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
        let queues : @jobs.Queues = { tasks: queue, }
        let files_root = @env.get_env_var("DS_FILES_ROOT")
          .filter(v => !v.trim().is_empty())
          .unwrap_or(".local/files")
        let files_key = match @env.get_env_var("DS_FILES_KEY") {
          Some(key) if !key.trim().is_empty() => key
          _ =>
            match @env.get_env_var("DS_PASSKEY_SECRET") {
              Some(key) if !key.trim().is_empty() => key
              _ => "dstag-local-dev-files"
            }
        }
        let files = @pg_files.new_file_store(
          db,
          root=files_root,
          key=files_key,
          url_prefix="/api/files",
        )
        let presence = @agent_reaction.sink()
        @agent_reaction.sweep(db) catch {
          _ => ()
        }
        let (catalog, github, urls) = @workers.configure(
          db,
          agents,
          @env.get_env_var("DS_WORKERS_FILE"),
        )
        let admins = @env.get_env_var("DS_WORKSPACE_ADMINS")
          .unwrap_or("")
          .split(",")
          .map(v => v.trim().to_owned())
          .to_array()
        let mcp = @mcp.Runtime::new(group, github~, urls~, admins~)
        let worker = @tasks.Worker::new(
          store=queue,
          queue_name=@jobs.chat_queue,
          tasks=[
            @dschat.handler(
              db,
              queues=if llm is Some(_) || !agents.is_empty() {
                Some(queues)
              } else {
                None
              },
            ),
          ],
        )
        if llm is Some(llm) {
          let routing = @tasks.Worker::new(
            store=queue,
            queue_name=@jobs.servant_queue,
            tasks=[
              @router_agent.handler(
                db,
                queues,
                llm,
                identity~,
                mcp=Some(mcp),
                files=Some(files),
                progress=Some(presence),
              ),
            ],
          )
          group.spawn_bg(no_wait=true, () => routing.run())
        }
        let dispatch = @worker_scheduler.handler(
          db,
          queues,
          agents,
          files=Some(files),
        )
        let dispatch_queues : Map[String, Unit] = Map([])
        for name, _ in agents {
          dispatch_queues[@jobs.worker_queue(name)] = ()
        }
        for row in db.query_all("SELECT DISTINCT worker_name FROM assignments") {
          dispatch_queues[@jobs.worker_queue((row.get(0) : String))] = ()
        }
        for
          row in db.query_all(
            "SELECT DISTINCT queue_name FROM dschat_tasks WHERE task_name=$1 AND status IN ('ready','running')",
            params=[@jobs.dispatch.name],
          ) {
          dispatch_queues[(row.get(0) : String)] = ()
        }
        if !agents.is_empty() || !dispatch_queues.is_empty() {
          dispatch_queues[@jobs.worker_fallback_queue] = ()
        }
        for queue_name, _ in dispatch_queues {
          let scheduler = @tasks.Worker::new(store=queue, queue_name~, tasks=[
            dispatch,
          ])
          group.spawn_bg(no_wait=true, () => scheduler.run())
        }
        let app = @api.app(
          db,
          auth,
          queue,
          catalog~,
          admins~,
          mcp=Some(mcp),
          identity~,
          team_name=@env.get_env_var("DS_TEAM_NAME").unwrap_or("DS Chat"),
          secure=@env.get_env_var("DS_LOCAL_HTTP") != Some("1"),
          files=Some(files),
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
