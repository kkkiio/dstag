///|
fn attachment_manifest(
  entries : Array[(Int64, @attachments.ImageData)],
) -> String {
  let children : Array[String] = entries.map(entry => {
    let (event_id, image) = entry
    @xml_prompt.element("attachment", attrs=[
      @xml_prompt.attr("event", event_id.to_string()),
      @xml_prompt.attr("id", image.id),
      @xml_prompt.attr("name", image.name),
      @xml_prompt.attr("content_type", image.content_type),
      @xml_prompt.attr("size", image.size.to_string()),
    ])
  })
  @xml_prompt.element("attachments", children~)
}

///|
fn attachment_marker(
  event_id : Int64,
  image : @attachments.ImageData,
) -> String {
  @xml_prompt.element("attachment_image", attrs=[
    @xml_prompt.attr("event", event_id.to_string()),
    @xml_prompt.attr("id", image.id),
  ])
}

///|
async fn load_batch_images(
  db : @database.DB,
  files : &@files.FileStore?,
  batch : @orchestration.Batch,
) -> Array[(Int64, @attachments.ImageData)] {
  let entries : Array[(Int64, @attachments.ImageData)] = []
  guard files is Some(store) else { return entries }
  let message_ids : Array[Int64] = []
  for event in batch.events {
    guard event.message_id is Some(raw) else { continue }
    let id : Int64? = Some(@string.parse_int64(raw)) catch { _ => None }
    guard id is Some(message_id) else { continue }
    message_ids.push(message_id)
  }
  if message_ids.is_empty() {
    return entries
  }
  let images = @attachments.load_base64(db, store, message_ids)
  let by_message : Map[Int64, Array[@attachments.ImageData]] = Map([])
  for image in images {
    match by_message.get(image.message_id) {
      Some(list) => list.push(image)
      None => by_message.set(image.message_id, [image])
    }
  }
  for event in batch.events {
    guard event.message_id is Some(raw) else { continue }
    let id : Int64? = Some(@string.parse_int64(raw)) catch { _ => None }
    guard id is Some(message_id) else { continue }
    match by_message.get(message_id) {
      Some(list) =>
        for image in list {
          entries.push((event.id, image))
        }
      None => ()
    }
  }
  entries
}

///|
async fn prompt(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  active : Ref[@orchestration.Servant],
  batch : @orchestration.Batch,
  accesses : @memory.Accesses,
  identity : @channels.ServantName,
  instructions : String,
  purpose : String,
  workers : Json,
  extra : Array[@tools.ToolDefinition],
  files : &@files.FileStore?,
) -> Unit {
  @async.with_task_group(group => {
    let make_session = (
      servant : @orchestration.Servant,
      journal : @session_journal.PostgresSessionJournal,
    ) => {
      let tools = @orchestrator_tools.for_batch(
        db, queues, servant, batch, workers,
      )
      tools.append(extra)
      tools.append(@memory.for_eval(db, servant.channel_id, accesses~))
      tools.append(@memory.wiki_for_eval(db, servant.channel_id))
      new_servant_session(
        llm,
        journal~,
        identity~,
        purpose~,
        instructions~,
        tools~,
        vm_launcher=async fn() -> &@codemode.VmChannel {
          Sandbox(@json_process.spawn(group, "node", ["servant/sandbox.mjs"]))
        },
      )
    }
    let images = load_batch_images(db, files, batch)
    let initial : Array[@agent_loop.InputMessageContent] = [
      Text(@xml_prompt.batch_context(batch)),
    ]
    if !images.is_empty() {
      initial.push(Text(attachment_manifest(images)))
      for entry in images {
        let (event_id, image) = entry
        initial.push(Text(attachment_marker(event_id, image)))
        initial.push(Image(data=image.base64, mime_type=image.content_type))
      }
    }
    let key = "\{batch.thread_id}:\{batch.max_event_id}"
    let session = prepare_context(db, active, llm, make_session, key, initial)
    @memory.attach(db, session, active.val.channel_id, active.val.session_id)
    session.prompt([{ content: initial, timestamp: @env.now(), }])
    guard session.messages().last()
      is Some(Assistant({ stop_reason: Stop, .. })) else {
      fail("Servant did not finish normally")
    }
  })
}

///|
async fn evaluate(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  channel : Int64,
  thread_id : Int64,
  attempt : Int32,
  identity : @channels.ServantName,
  mcp : @mcp.Runtime?,
  files : &@files.FileStore?,
  progress~ : &@orchestration.ProgressSink? = None,
) -> Unit {
  let settings =
    #|SELECT COALESCE((config->>'servant_enabled')::boolean,true),
    #| COALESCE(config->>'servant_prompt',''),
    #| COALESCE(config->>'purpose',''),w.descriptions,COALESCE(config->'mcp','{}'::jsonb)
    #|FROM channels c JOIN channel_workers w ON w.channel_id=c.id WHERE c.id=$1
  let servant = Ref(@orchestration.ensure_servant(db, channel))
  while true {
    let row = db.query_one(settings, params=[channel])
    guard (row.get(0) : Bool) else { return }
    let instructions : String = row.get(1)
    let purpose : String = row.get(2)
    let batch : @orchestration.Batch? = @orchestration.begin_batch(
      db,
      servant.val,
      thread_id,
    ) catch {
      @orchestration.InactiveThread => None
      err => raise err
    }
    guard batch is Some(batch) else { return }
    async fn report(active : Bool, failed : Bool) -> Unit {
      if progress is Some(sink) {
        @orchestration.report_batch(
          db,
          sink,
          identity.handle,
          batch.thread_id,
          batch.channel_id,
          batch.events,
          active~,
          failed~,
        ) catch {
          _ => ()
        }
      }
    }
    let accesses = @memory.Accesses::new()
    report(true, false)
    let outcome : Result[Unit, Error] = try {
      prompt(
        db,
        queues,
        llm,
        servant,
        batch,
        accesses,
        identity,
        instructions,
        purpose,
        row.get(3),
        match mcp {
          Some(runtime) => runtime.tools(channel, row.get(4))
          None => []
        },
        files,
      )
      Ok(())
    } catch {
      e => Err(e)
    }
    if outcome is Err(e) {
      @async.protect_from_cancel(() => report(false, true))
      let mut addressed_count = 0
      for event in batch.events {
        if event.is_human && event.addressed is Some(_) {
          addressed_count += 1
        }
      }
      @slog.error(
        "Servant batch failed after acknowledgement",
        category="dstag.servant",
        attrs=(
          {
            "channel_id": Json::number(channel.to_double()),
            "thread_id": Json::number(thread_id.to_double()),
            "batch_max_event_id": Json::number(batch.max_event_id.to_double()),
            "event_count": Json::number(batch.events.length().to_double()),
            "addressed_count": Json::number(addressed_count.to_double()),
            "attempt": Json::number(attempt.to_double()),
            "error": Json::string(e.to_string()),
          } : Json),
      )
      if @async.is_being_cancelled() {
        raise e
      }
      return
    }
    @orchestration.finish_batch(db, servant.val, batch.thread_id, on_completed=tx => {
      accesses.commit(tx, channel)
    })
    report(false, false)
  }
}

///|
/// Serialize Servant turns per Channel. Each prompt waits for the full AgentLoop,
/// including tool effects, before committing the Thread Event offset.
pub fn handler(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  mcp~ : @mcp.Runtime? = None,
  identity~ : @channels.ServantName = @channels.default_servant,
  files~ : &@files.FileStore? = None,
  progress~ : &@orchestration.ProgressSink? = None,
) -> @tasks.TaskHandler {
  @jobs.evaluate.bind((ctx, thread_id) => {
    let channel : Int64? = match
      db.query_opt(
        "SELECT s.channel_id FROM threads th JOIN sources s ON s.id=th.source_id WHERE th.id=$1",
        params=[thread_id],
      ) {
      Some(row) => Some(row.get(0))
      None => None
    }
    guard channel is Some(channel) else { return Json::null() }
    let attempt = ctx.attempt
    @jobs.serialized(
      db,
      channel,
      queues.tasks,
      @jobs.evaluate,
      thread_id,
      queue_name=ctx.task_result.queue_name,
      () => {
        evaluate(
          db,
          queues,
          llm,
          channel,
          thread_id,
          attempt,
          identity,
          mcp,
          files,
          progress~,
        )
      },
    )
    Json::null()
  })
}
