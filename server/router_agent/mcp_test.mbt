///|
async fn run_job(
  worker : @tasks.Worker,
  db : @database.DB,
  task_name : String,
) -> Unit {
  assert_true(
    @async.with_timeout(10000, () => worker.run_once()),
    msg=task_name,
  )
  let row = db.query_one(
    "SELECT status,errors::text FROM dschat_tasks WHERE task_name=$1 ORDER BY started_at DESC NULLS LAST, enqueued_at DESC, id DESC LIMIT 1",
    params=[task_name],
  )
  assert_eq((row.get(0) : String), "successful", msg=(row.get(1) : String))
}

///|
async test "Channel administrators bind MCP tools to the Router and only workspace admins can use installations" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
  defer @async.protect_from_cancel(() => container.cleanup())
  @core_async.with_task_group(io => {
    let endpoint = @http.Server(@socket.Addr::parse("127.0.0.1:0"))
    let url = "http://127.0.0.1:\{endpoint.local_addr().port}/mcp"
    let mut discovered = 0
    io.spawn_bg(no_wait=true, () => {
      endpoint.run_forever((req, conn) => {
        assert_eq(req.headers.get("Authorization"), Some("Bearer sample"))
        guard @json.parse(conn.text.read_all())
          is { "id": id, "method": String(method_), .. } else {
          fail("missing RPC")
        }
        let result : Json = match method_ {
          "server/discover" => {
            discovered += 1
            {
              "supportedVersions": ["2026-07-28"],
              "capabilities": { "tools": {} },
            }
          }
          "tools/list" =>
            {
              "tools": [
                { "name": "status", "inputSchema": { "type": "object" } },
              ],
            }
          "tools/call" => { "content": [{ "type": "text", "text": "online" }] }
          _ => fail("unexpected method")
        }
        conn.send_response(200, "OK", extra_headers={
          "Content-Type": "application/json",
        })
        conn.text.write(
          ({ "jsonrpc": "2.0", "id": id, "result": result } : Json).stringify(),
        )
      })
    })
    let app : @github.App = @json.from_json({
      "app_id": "123",
      "private_key_file": "/unused",
      "installations": { "personal": { "id": "456", "owner": "example" } },
    })
    let mcp = @mcp.Runtime::new(io, github=Some(app), admins=["a"], urls=[url])
    @async.with_task_group(group => {
      let (db, executor) = @pg.open_db(
        container.connection_string(ssl_mode="disable"),
      )
      group.spawn_bg(no_wait=true, () => executor.run())
      db.ready()
      defer db.close()
      db.batch_execute(@fs.read_file("../migrations/dstag/schema.sql").text())
      db.batch_execute(@fs.read_file("../migrations/dschat/schema.sql").text())
      db.batch_execute(
        (
          #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES('a','Alice','a@example.test',true),('b','Bob','b@example.test',true)
        ),
      )
      let channel = @chat.create_channel(db, "a", "ops")
      let other = @chat.create_channel(db, "b", "apps")
      let github : Json = {
        "action": "save",
        "name": "github",
        "url": "https://api.githubcopilot.com/mcp/",
        "headers": { "X-MCP-Readonly": "true" },
        "enabled": false,
        "installation": "personal",
        "repositories": ["123"],
      }
      for
        cmd in [
          github,
          { "action": "repositories", "installation": "personal" },
        ] {
        try mcp.settings(db, "b", other, cmd) catch {
          @chat.Forbidden => ()
          e => raise e
        } noraise {
          _ => fail("expected workspace permission check")
        }
      }
      assert_true(
        mcp.settings(db, "a", channel, github)
        is { "servers": [{ "repositories": ["123"], .. }], .. },
      )
      @chat.add_member(db, "a", channel, "b@example.test")
      ignore(
        db.execute(
          "UPDATE dschat_channel_members SET role='admin' WHERE channel_id=$1 AND user_id='b'",
          params=[channel],
        ),
      )
      for action in ["remove", "test", "save"] {
        try
          mcp.settings(db, "b", channel, {
            "action": action,
            "name": "github",
            "url": url,
            "installation": Json::null(),
            "enabled": true,
            "headers": {},
          })
        catch {
          @chat.Forbidden => ()
          e => raise e
        } noraise {
          _ => fail("expected GitHub settings to remain private")
        }
      }
      for
        bad in (
          [
            {
              "action": "save",
              "name": "github",
              "url": url,
              "enabled": true,
              "headers": {},
              "installation": "personal",
              "repositories": "all",
            },
            {
              "action": "save",
              "name": "github",
              "url": "https://api.githubcopilot.com/mcp/",
              "enabled": true,
              "headers": {},
              "installation": "personal",
              "repositories": [],
            },
            {
              "action": "save",
              "name": "external",
              "url": url,
              "enabled": true,
              "headers": { "X-Test": "x\r\ny" },
              "installation": Json::null(),
            },
          ] : Array[Json]) {
        try mcp.settings(db, "a", channel, bad) catch {
          @channels.InvalidRequest => ()
          e => raise e
        } noraise {
          _ => fail("expected invalid configuration")
        }
      }
      ignore(
        mcp.settings(db, "a", channel, { "action": "remove", "name": "github" }),
      )
      let saved = mcp.settings(db, "a", channel, {
        "action": "save",
        "name": "monitor",
        "url": url,
        "headers": { "Authorization": "Bearer sample" },
        "enabled": true,
        "installation": Json::null(),
      })
      assert_true(
        saved
        is { "servers": [{ "headers": { "Authorization": Null, .. }, .. }], .. },
      )
      assert_true(
        mcp.settings(db, "b", other, { "action": "list" })
        is { "servers": [], "installations": [], .. },
      )
      let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
      let queues : @jobs.Queues = { tasks: queue, }
      let ingest = @tasks.Worker::new(
        store=queue,
        queue_name=@jobs.chat_queue,
        tasks=[@source.handler(db, queues=Some(queues))],
      )
      let llm = @faux.FauxLLM()
      let route = @tasks.Worker::new(
        store=queue,
        queue_name=@jobs.servant_queue,
        tasks=[@router_agent.handler(db, queues, llm, mcp=Some(mcp))],
      )
      for _ in 0..<2 {
        let code =
          #|const result = await tools.mcp__monitor__status({})
          #|await tools.servant_route({action:'reply',text:result.content[0].text})
        llm.append_responses([
          @faux.faux_message(
            [@faux.faux_tool_call("codemode", { "code": code })],
            stop_reason=ToolUse,
          ),
          @faux.faux_message([@faux.faux_text("done")]),
        ])
        let root = @chat.post(db, queue, "a", channel, "@ds status?")
        run_job(ingest, db, @chat.created.name)
        run_job(route, db, @jobs.evaluate.name)
        @source.deliver(db)
        assert_true(
          @chat.messages(db, "a", channel, root=Some(root))
          is [{ "content": "online", .. }],
        )
      }
      assert_eq(discovered, 1)
      assert_true(
        mcp.settings(db, "a", channel, { "action": "remove", "name": "monitor" })
        is { "servers": [], .. },
      )
    })
  })
}
