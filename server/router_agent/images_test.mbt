///|
async fn run_image_job(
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
async fn upload_test_image(
  db : @database.DB,
  store : &@files.FileStore,
  channel : Int64,
  name : String,
  bytes : Bytes,
) -> String {
  let upload = @attachments.create_upload(
    db,
    store,
    channel,
    "a",
    name,
    "image/png",
    bytes.length().to_int64(),
  )
  store.put(key="attachments/\{upload.id}", bytes, content_type="image/png")
  upload.id
}

///|
priv struct RouterImageCaptureLLM {
  inner : @faux.FauxLLM
  prompts : Array[Json]
}

///|
impl @agent_loop.LLM for RouterImageCaptureLLM with fn generate(
  self : RouterImageCaptureLLM,
  ctx : @agent_loop.Context,
  sink~ : async (@agent_loop.GenerationEvent) -> Unit,
) -> @agent_loop.AssistantMessage {
  let mut blocks : Array[Json] = []
  for message in ctx.messages {
    if message is User(user) {
      blocks = []
      for block in user.content {
        match block {
          @agent_loop.InputMessageContent::Text(text) =>
            blocks.push(({ "type": "text", "text": text } : Json))
          @agent_loop.InputMessageContent::Image(data~, mime_type~) =>
            blocks.push(
              ({ "type": "image", "data": data, "mimeType": mime_type } : Json),
            )
        }
      }
    }
  }
  self.prompts.push(Json::array(blocks))
  self.inner.generate(ctx, sink~)
}

///|
priv struct ImageCaptureAgent {
  turns : Array[@worker_scheduler.Turn]
}

///|
impl @worker_scheduler.Agent for ImageCaptureAgent with fn run(
  self,
  turn,
  bind~,
) {
  ignore(bind)
  self.turns.push(turn)
  "Image reviewed"
}

///|
impl @worker_scheduler.Agent for ImageCaptureAgent with fn terminate(
  _self,
  _remote,
) {
  ()
}

///|
async test "Router and Worker receive image attachments with metadata" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
  defer @async.protect_from_cancel(() => container.cleanup())
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(
      container.connection_string(ssl_mode="disable"),
    )
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    db.batch_execute(@fs.read_file("../migrations/dstag/schema.sql").text())
    db.batch_execute(@fs.read_file("../migrations/dschat/schema.sql").text())
    ignore(
      db.execute(
        (
          #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES ('a','Alice','alice@example.test',true)
        ),
      ),
    )
    let channel = @chat.create_channel(db, "a", "team")
    @chat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "devin_cloud": { "add": true } } },
      catalog={
        "devin_cloud": {
          snapshot: { "type": "devin_cloud" },
          channel_managed: true,
        },
      },
    )
    @chat.update_settings(db, "a", channel, {
      "purpose": "Browser compatibility",
    })
    let root = @fs.tmpdir(prefix="dstag-router-images-")
    defer @async.protect_from_cancel(() => {
      @fs.rmdir(root, recursive=true, allow_missing=true)
    })
    let store = @pg_files.new_file_store(
      db,
      root~,
      key="test-key",
      url_prefix="/api/files",
      default_expires=60_000,
    )
    let bytes = b"\x89PNG\r\n\x1a\nrouter-image"
    let attachment_id = upload_test_image(
      db, store, channel, "photo.png", bytes,
    )
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let ingest = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @source.handler(db, queues=Some(queues)),
    ])
    let capture = RouterImageCaptureLLM::{
      inner: @faux.FauxLLM(),
      prompts: [],
    }
    let accept =
      #|await tools.orchestrator_route({action:"accept",title:"Inspect image",acknowledgement:"Looking"})
    for _ in 0..<2 {
      capture.inner.append_responses([
        @faux.faux_message(
          [@faux.faux_tool_call("codemode", { "code": accept })],
          stop_reason=ToolUse,
        ),
        @faux.faux_message([@faux.faux_text("done")]),
      ])
    }
    let route = @tasks.Worker::new(store=queue, queue_name=@jobs.router_queue, tasks=[
      @router_agent.handler(db, queues, capture, files=Some(store)),
    ])
    let image_message = @chat.post(
      db,
      queue,
      "a",
      channel,
      "@ds inspect screenshot",
      attachments=[attachment_id],
      files=Some(store),
    )
    run_image_job(ingest, db, @chat.created.name)
    run_image_job(route, db, @jobs.evaluate.name)
    let trigger_id : Int64 = db
      .query_one("SELECT id FROM triggers WHERE meta->>'message_id'=$1", params=[
        image_message.to_string(),
      ])
      .get(0)
    guard capture.prompts.last() is Some(Array(blocks)) else {
      fail("router did not capture image prompt")
    }
    assert_eq(blocks.length(), 4)
    guard blocks[3]
      is { "type": "image", "data": String(data), "mimeType": String(mime), .. } else {
      fail("missing router image block")
    }
    assert_eq(data, @base64.encode(bytes))
    assert_eq(mime, "image/png")
    guard blocks[2] is { "type": "text", "text": String(marker), .. } &&
      marker.contains(attachment_id) &&
      marker.contains(trigger_id.to_string()) else {
      fail("missing router attachment marker")
    }
    let mut text = ""
    for block in blocks {
      if block is { "type": "text", "text": String(value), .. } {
        text += value + "\n"
      }
    }
    assert_true(text.contains("<eval "))
    assert_true(text.contains("trigger=\"" + trigger_id.to_string() + "\""))
    assert_true(text.contains("id=\"" + attachment_id + "\""))
    assert_true(text.contains("name=\"photo.png\""))
    assert_true(text.contains("content_type=\"image/png\""))
    assert_true(
      text.contains("size=\"" + bytes.length().to_int64().to_string() + "\""),
    )
    let plain = @chat.post(db, queue, "a", channel, "@ds plain task")
    run_image_job(ingest, db, @chat.created.name)
    run_image_job(route, db, @jobs.evaluate.name)
    guard capture.prompts.last() is Some(Array(plain_blocks)) else {
      fail("router did not capture plain prompt")
    }
    assert_eq(plain_blocks.length(), 1)
    guard plain_blocks is [{ "type": "text", "text": String(plain_text), .. }] else {
      fail("text-only router prompt changed shape")
    }
    assert_true(plain_text.contains("<eval "))
    assert_false(plain_text.contains("<attachments>"))
    assert_false(plain_text.contains("<attachment_image"))
    let captured_turns : Array[@worker_scheduler.Turn] = []
    let capture_agent = ImageCaptureAgent::{ turns: captured_turns, }
    let dispatch = @tasks.Worker::new(
      store=queue,
      queue_name=@jobs.worker_queue("devin_cloud"),
      tasks=[
        @worker_scheduler.handler(
          db,
          queues,
          { "devin_cloud": capture_agent },
          files=Some(store),
        ),
      ],
    )
    for _ in 0..<2 {
      run_image_job(dispatch, db, @jobs.dispatch.name)
    }
    assert_eq(captured_turns.length(), 2)
    let mut found_image = false
    let mut found_plain = false
    for turn in captured_turns {
      if turn.scope == "@ds inspect screenshot" {
        found_image = true
        assert_eq(turn.images.length(), 1)
        let image = turn.images[0]
        assert_eq(image.id, attachment_id)
        assert_eq(image.message_id, image_message)
        assert_eq(image.name, "photo.png")
        assert_eq(image.content_type, "image/png")
        assert_eq(image.size, bytes.length().to_int64())
        assert_eq(image.base64, @base64.encode(bytes))
        guard turn.inputs
          is [
            {
              "attachments": [
                {
                  "id": String(meta_id),
                  "name": String(meta_name),
                  "content_type": String(meta_type),
                  "size": Number(meta_size, ..),
                  ..
                },
              ],
              ..
            },
          ] else {
          fail("missing input attachment metadata")
        }
        assert_eq(meta_id, attachment_id)
        assert_eq(meta_name, "photo.png")
        assert_eq(meta_type, "image/png")
        assert_eq(meta_size.to_int64(), bytes.length().to_int64())
      } else if turn.scope == "@ds plain task" {
        found_plain = true
        assert_true(turn.images.is_empty())
        guard turn.inputs is [{ "attachments": Array(items), .. }] else {
          fail("missing empty input attachment metadata")
        }
        assert_true(items.is_empty())
      }
    }
    assert_true(found_image)
    assert_true(found_plain)
    ignore(plain)
  })
}

///|
async test "Devin Cloud sends image content blocks with the text prompt" {
  let container = @postgres.run(image="paradedb/paradedb:0.28.1-pg16")
  defer @async.protect_from_cancel(() => container.cleanup())
  @async.with_task_group(group => {
    let (db, executor) = @pg.open_db(
      container.connection_string(ssl_mode="disable"),
    )
    group.spawn_bg(no_wait=true, () => executor.run())
    db.ready()
    defer db.close()
    db.batch_execute(@fs.read_file("../migrations/dstag/schema.sql").text())
    db.batch_execute(@fs.read_file("../migrations/dschat/schema.sql").text())
    ignore(
      db.execute(
        (
          #|INSERT INTO "user"(id,name,email,"emailVerified") VALUES ('a','Alice','alice@example.test',true)
        ),
      ),
    )
    let channel = @chat.create_channel(db, "a", "team")
    @chat.update_settings(
      db,
      "a",
      channel,
      { "workers": { "devin_cloud": { "add": true } } },
      catalog={
        "devin_cloud": {
          snapshot: { "type": "devin_cloud" },
          channel_managed: true,
        },
      },
    )
    @chat.update_settings(db, "a", channel, {
      "purpose": "Browser compatibility",
    })
    let root = @fs.tmpdir(prefix="dstag-devin-images-")
    defer @async.protect_from_cancel(() => {
      @fs.rmdir(root, recursive=true, allow_missing=true)
    })
    let store = @pg_files.new_file_store(
      db,
      root~,
      key="test-key",
      url_prefix="/api/files",
      default_expires=60_000,
    )
    let bytes = b"\x89PNG\r\n\x1a\ndevin-image"
    let attachment_id = upload_test_image(
      db, store, channel, "photo.png", bytes,
    )
    let queue = @pg_tasks.PostgresTaskBackend::new(db, table="dschat_tasks")
    let queues : @jobs.Queues = { tasks: queue, }
    let ingest = @tasks.Worker::new(store=queue, queue_name=@jobs.chat_queue, tasks=[
      @source.handler(db, queues=Some(queues)),
    ])
    let llm = @faux.FauxLLM()
    llm.append_responses([
      @faux.faux_message(
        [
          @faux.faux_tool_call("codemode", {
            "code": "await tools.orchestrator_route({action:'accept',title:'Redirect',acknowledgement:'On it'})",
          }),
        ],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    let route = @tasks.Worker::new(store=queue, queue_name=@jobs.router_queue, tasks=[
      @router_agent.handler(db, queues, llm, files=Some(store)),
    ])
    let message = @chat.post(
      db,
      queue,
      "a",
      channel,
      "@ds fix the redirect",
      attachments=[attachment_id],
      files=Some(store),
    )
    run_image_job(ingest, db, @chat.created.name)
    run_image_job(route, db, @jobs.evaluate.name)
    let agent = @devin_cloud.DevinCloud::new(command="node", args=[
      "workers/devin_cloud/test_image_agent.mjs",
      attachment_id,
      @base64.encode(bytes),
      bytes.length().to_int64().to_string(),
    ])
    let dispatch = @tasks.Worker::new(
      store=queue,
      queue_name=@jobs.worker_queue("devin_cloud"),
      tasks=[
        @worker_scheduler.handler(
          db,
          queues,
          { "devin_cloud": agent },
          files=Some(store),
        ),
      ],
    )
    run_image_job(dispatch, db, @jobs.dispatch.name)
    assert_eq(
      (
        db
        .query_one(
          "SELECT content_snapshot FROM triggers WHERE kind='worker_response'",
        )
        .get(0) : String),
      "Screenshot checked",
    )
    assert_eq(
      (
        db
        .query_one("SELECT count(*) FROM inputs WHERE delivered_at IS NOT NULL")
        .get(0) : Int64),
      1L,
    )
    assert_true(message > 0L)
  })
}
