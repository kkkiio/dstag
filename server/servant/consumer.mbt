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
async fn process_channel(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  channel : Int64,
  identity : @channels.ServantName,
  mcp : @mcp.Runtime?,
  files : &@files.FileStore?,
  progress : &@orchestration.ProgressSink?,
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
    ) catch {
      @orchestration.InactiveServant => None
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
      let failure = @orchestration.fail_batch(
        db,
        servant.val,
        batch,
        e.to_string(),
      )
      if failure is Skipped {
        @async.protect_from_cancel(() => report(false, true))
        continue
      }
      return
    }
    let finished = @orchestration.finish_batch(db, servant.val, batch, on_completed=tx => {
      accesses.commit(tx, channel)
    })
    guard finished else { return }
    report(false, false)
  }
}

///|
/// Consumes due batches for one Channel while holding its advisory lock.
pub async fn consume_channel(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  channel : Int64,
  identity~ : @channels.ServantName = @channels.default_servant,
  mcp~ : @mcp.Runtime? = None,
  files~ : &@files.FileStore? = None,
  progress~ : &@orchestration.ProgressSink? = None,
) -> Unit {
  db.with_conn(conn => {
    let acquired : Bool = conn
      .query_one("SELECT pg_try_advisory_lock($1::bigint)", params=[channel])
      .get(0)
    guard acquired else { return }
    defer @async.protect_from_cancel(() => {
      ignore(
        conn.query_one("SELECT pg_advisory_unlock($1::bigint)", params=[channel]),
      )
    })
    process_channel(db, queues, llm, channel, identity, mcp, files, progress)
  })
}

///|
/// Polls Channels every second and runs a consumer coroutine per due Channel.
pub async fn run_consumer(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  identity~ : @channels.ServantName = @channels.default_servant,
  mcp~ : @mcp.Runtime? = None,
  files~ : &@files.FileStore? = None,
  progress~ : &@orchestration.ProgressSink? = None,
) -> Unit {
  @async.with_task_group(group => {
    while true {
      let channels : Array[Int64] = @orchestration.due_channels(db) catch {
        err => {
          if @async.is_being_cancelled() {
            raise err
          }
          @slog.warn(
            "Servant consumer poll failed",
            category="dstag.servant",
            attrs=({ "error": Json::string(err.to_string()) } : Json),
          )
          []
        }
      }
      for channel in channels {
        group.spawn_bg(no_wait=true, () => {
          consume_channel(
            db,
            queues,
            llm,
            channel,
            identity~,
            mcp~,
            files~,
            progress~,
          ) catch {
            err => {
              if @async.is_being_cancelled() {
                raise err
              }
              @slog.error(
                "Servant channel consumer failed",
                category="dstag.servant",
                attrs=(
                  {
                    "channel_id": Json::number(channel.to_double()),
                    "error": Json::string(err.to_string()),
                  } : Json),
              )
            }
          }
        })
      }
      @async.sleep(1000)
    }
  })
}
