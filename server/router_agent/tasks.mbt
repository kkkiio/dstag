///|
fn attachment_manifest(
  entries : Array[(Int64, @attachments.ImageData)],
) -> String {
  let children : Array[String] = entries.map(entry => {
    let (trigger_id, image) = entry
    @xml_prompt.element("attachment", attrs=[
      @xml_prompt.attr("trigger", trigger_id.to_string()),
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
  trigger_id : Int64,
  image : @attachments.ImageData,
) -> String {
  @xml_prompt.element("attachment_image", attrs=[
    @xml_prompt.attr("trigger", trigger_id.to_string()),
    @xml_prompt.attr("id", image.id),
  ])
}

///|
async fn load_eval_images(
  db : @database.DB,
  files : &@files.FileStore?,
  batch : @orchestration.Eval,
) -> Array[(Int64, @attachments.ImageData)] {
  let entries : Array[(Int64, @attachments.ImageData)] = []
  guard files is Some(store) else { return entries }
  let message_ids : Array[Int64] = []
  for trigger in batch.triggers {
    guard trigger.message_id is Some(raw) else { continue }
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
  for trigger in batch.triggers {
    guard trigger.message_id is Some(raw) else { continue }
    let id : Int64? = Some(@string.parse_int64(raw)) catch { _ => None }
    guard id is Some(message_id) else { continue }
    match by_message.get(message_id) {
      Some(list) =>
        for image in list {
          entries.push((trigger.id, image))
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
  active : Ref[@orchestration.Router],
  batch : @orchestration.Eval,
  accesses : @memory.Accesses,
  identity : @channels.RouterName,
  instructions : String,
  purpose : String,
  workers : Json,
  extra : Array[@tools.ToolDefinition],
  files : &@files.FileStore?,
) -> Unit {
  @async.with_task_group(group => {
    let make_session = (
      router : @orchestration.Router,
      journal : @session_journal.PostgresSessionJournal,
    ) => {
      let tools = @orchestrator_tools.for_eval(
        db, queues, router, batch, workers,
      )
      tools.append(extra)
      tools.append(@memory.for_eval(db, router.channel_id, accesses~))
      tools.append(@memory.wiki_for_eval(db, router.channel_id))
      new_router_session(
        llm,
        journal~,
        identity~,
        purpose~,
        instructions~,
        tools~,
        vm_launcher=async fn() -> &@codemode.VmChannel {
          Sandbox(
            @json_process.spawn(group, "node", ["router_agent/sandbox.mjs"]),
          )
        },
      )
    }
    let images = load_eval_images(db, files, batch)
    let facts = @orchestration.eval_facts(db, batch)
    let initial : Array[@agent_loop.InputMessageContent] = [
      Text(@xml_prompt.eval_context(batch, facts~)),
    ]
    if !images.is_empty() {
      initial.push(Text(attachment_manifest(images)))
      for entry in images {
        let (trigger_id, image) = entry
        initial.push(Text(attachment_marker(trigger_id, image)))
        initial.push(Image(data=image.base64, mime_type=image.content_type))
      }
    }
    let session = prepare_context(
      db,
      active,
      llm,
      make_session,
      batch.id,
      initial,
    )
    @memory.attach(db, session, active.val.channel_id, active.val.session_id)
    let ask = async fn(content : Array[@agent_loop.InputMessageContent]) {
      session.prompt([{ content, timestamp: @env.now(), }])
      guard session.messages().last()
        is Some(Assistant({ stop_reason: Stop, .. })) else {
        fail("Router did not finish normally")
      }
    }
    ask(initial)
    let pending =
      #|SELECT t.id FROM eval_triggers et JOIN triggers t ON t.id=et.trigger_id
      #|WHERE et.eval_id=$1 AND ((t.is_human AND t.addressed IS NOT NULL) OR t.assignment_id IS NOT NULL)
      #|AND NOT EXISTS(SELECT 1 FROM decisions d WHERE d.primary_trigger_id=t.id)
    let missing = db
      .query_all(pending, params=[batch.id])
      .map(r => (r.get(0) : Int64).to_string())
    if !missing.is_empty() {
      ask([Text(@xml_prompt.unresolved_followup(missing))])
    }
  })
}

///|
async fn prompt_notice(
  db : @database.DB,
  llm : &@agent_loop.LLM,
  active : Ref[@orchestration.Router],
  notice : @orchestration.Notice,
  policy_version : String,
  accesses : @memory.Accesses,
  identity : @channels.RouterName,
  instructions : String,
  purpose : String,
  extra : Array[@tools.ToolDefinition],
) -> Unit {
  @async.with_task_group(group => {
    let make_session = (
      router : @orchestration.Router,
      journal : @session_journal.PostgresSessionJournal,
    ) => {
      let tools = @orchestrator_tools.for_notice(
        db, router, notice, policy_version,
      )
      tools.append(extra)
      tools.append(@memory.for_eval(db, router.channel_id, accesses~))
      tools.append(@memory.wiki_for_eval(db, router.channel_id))
      new_router_session(
        llm,
        journal~,
        identity~,
        purpose~,
        instructions~,
        tools~,
        vm_launcher=async fn() -> &@codemode.VmChannel {
          Sandbox(
            @json_process.spawn(group, "node", ["router_agent/sandbox.mjs"]),
          )
        },
      )
    }
    let initial : Array[@agent_loop.InputMessageContent] = [
      Text(@xml_prompt.owned_notice(notice)),
    ]
    let session = prepare_context(
      db,
      active,
      llm,
      make_session,
      -notice.id,
      initial,
    )
    @memory.attach(db, session, active.val.channel_id, active.val.session_id)
    session.prompt([{ content: initial, timestamp: @env.now(), }])
    guard session.messages().last()
      is Some(Assistant({ stop_reason: Stop, .. })) else {
      fail("Router did not finish normally")
    }
  })
}

///|
async fn evaluate(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  channel : Int64,
  identity : @channels.RouterName,
  last_attempt : Bool,
  mcp : @mcp.Runtime?,
  files : &@files.FileStore?,
  progress~ : &@orchestration.ProgressSink? = None,
) -> Unit {
  let settings =
    #|SELECT COALESCE((config->>'router_enabled')::boolean,true),
    #| COALESCE(config->>'router_prompt',''),md5((config - 'inspect' - 'wiki' - 'show_progress' - 'purpose')::text || w.descriptions::text),
    #| COALESCE(config->>'purpose',''),w.descriptions,COALESCE(config->'mcp','{}'::jsonb)
    #|FROM channels c JOIN channel_workers w ON w.channel_id=c.id WHERE c.id=$1
  let router = Ref(@orchestration.ensure_router(db, channel))
  while true {
    let row = db.query_one(settings, params=[channel])
    guard (row.get(0) : Bool) else { return }
    let instructions : String = row.get(1)
    let policy_version : String = row.get(2)
    let purpose : String = row.get(3)
    if @orchestration.next_notice(db, channel) is Some(notice) {
      let accesses = @memory.Accesses::new()
      let outcome : Result[Unit, Error] = try {
        prompt_notice(
          db,
          llm,
          router,
          notice,
          policy_version,
          accesses,
          identity,
          instructions,
          purpose,
          match mcp {
            Some(runtime) => runtime.tools(channel, row.get(5))
            None => []
          },
        )
        Ok(())
      } catch {
        e => Err(e)
      }
      if outcome is Err(e) {
        if last_attempt && !@async.is_being_cancelled() {
          @orchestration.finish_notice(db, router.val, notice.id)
        }
        raise e
      }
      @orchestration.finish_notice(db, router.val, notice.id)
      db.with_transaction(tx => accesses.commit(tx, channel))
      continue
    }
    guard @orchestration.begin_eval(db, router.val, policy_version~)
      is Some(batch) else {
      return
    }
    async fn report(active : Bool) -> Unit {
      if progress is Some(sink) {
        batch.report(db, sink, identity.handle, active~) catch {
          _ => ()
        }
      }
    }
    let accesses = @memory.Accesses::new()
    if !batch.triggers.is_empty() {
      report(true)
      let outcome : Result[Unit, Error] = try {
        prompt(
          db,
          queues,
          llm,
          router,
          batch,
          accesses,
          identity,
          instructions,
          purpose,
          row.get(4),
          match mcp {
            Some(runtime) => runtime.tools(channel, row.get(5))
            None => []
          },
          files,
        )
        Ok(())
      } catch {
        e => Err(e)
      }
      if outcome is Err(e) {
        let cancelled = @async.is_being_cancelled()
        if last_attempt && !cancelled {
          @orchestration.finish_eval(db, router.val, batch.id, failed=true)
        }
        @async.protect_from_cancel(() => report(false))
        raise e
      }
    }
    @orchestration.finish_eval(db, router.val, batch.id, on_completed=tx => {
      accesses.commit(tx, channel)
    })
    report(false)
  }
}

///|
/// Serialize turns per Channel. Each prompt waits for the full AgentLoop,
/// including tool effects, before acknowledging its frozen Thread batch.
pub fn handler(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  mcp~ : @mcp.Runtime? = None,
  identity~ : @channels.RouterName = @channels.default_router,
  files~ : &@files.FileStore? = None,
  progress~ : &@orchestration.ProgressSink? = None,
) -> @tasks.TaskHandler {
  @jobs.evaluate.bind((ctx, channel) => {
    @jobs.serialized(
      db,
      channel,
      queues.tasks,
      @jobs.evaluate,
      channel,
      queue_name=ctx.task_result.queue_name,
      () => {
        evaluate(
          db,
          queues,
          llm,
          channel,
          identity,
          ctx.attempt >= ctx.task_result.max_attempts,
          mcp,
          files,
          progress~,
        )
      },
    )
    Json::null()
  })
}
