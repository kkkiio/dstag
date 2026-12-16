///|
fn context(batch : @orchestration.Eval) -> String {
  let events : Array[Json] = batch.triggers.map(t => {
    "id": t.id.to_string(),
    "kind": t.kind,
    "thread": t.thread_id.map(id => id.to_string()),
    "ticket": t.ticket_id.map(id => id.to_string()),
    "assignment": t.assignment_id.map(id => id.to_string()),
    "request": t.request_id.map(id => id.to_string()),
    "actor": t.actor,
    "human": t.is_human,
    "text": t.content,
    "time": t.occurred_at,
    "addressed": t.addressed is Some(_),
    "required": t.required(),
  })
  let data : Json = {
    "eval": batch.id.to_string(),
    "thread": batch.thread_id.to_string(),
    "triggers": events,
  }
  data.stringify()
}

///|
fn trigger_message_id(trigger : @orchestration.Trigger) -> Int64? {
  guard trigger.is_human && trigger.addressed is Some(_) else { return None }
  match trigger.message_id {
    Some(raw) => Some(@string.parse_int64(raw)) catch { _ => None }
    None => None
  }
}

///|
async fn set_trigger_reaction(
  db : @database.DB,
  channel : Int64,
  trigger : @orchestration.Trigger,
  agent : String,
  emoji : String,
  active : Bool,
) -> Unit {
  guard trigger_message_id(trigger) is Some(message_id) else { return }
  ignore(
    @chat.set_agent_reaction(db, channel, message_id, agent, emoji, active) catch {
      _ => ()
    },
  )
}

///|
async fn mark_activity_start(
  db : @database.DB,
  channel : Int64,
  batch : @orchestration.Eval,
  agent : String,
) -> Unit {
  for trigger in batch.triggers {
    guard trigger_message_id(trigger) is Some(_) else { continue }
    for emoji in ["👀", "✅", "❌"] {
      set_trigger_reaction(db, channel, trigger, agent, emoji, false) catch {
        _ => ()
      }
    }
    set_trigger_reaction(db, channel, trigger, agent, "👀", true) catch {
      _ => ()
    }
  }
}

///|
async fn mark_activity_complete(
  db : @database.DB,
  channel : Int64,
  batch : @orchestration.Eval,
  agent : String,
  failed~ : Bool,
  cancelled~ : Bool = false,
) -> Unit {
  let decisions : Map[Int64, String] = Map([])
  for
    row in db.query_all(
      "SELECT primary_trigger_id,kind FROM decisions WHERE eval_id=$1",
      params=[batch.id],
    ) {
    let id : Int64 = row.get(0)
    let kind : String = row.get(1)
    decisions.set(id, kind)
  }
  for trigger in batch.triggers {
    guard trigger_message_id(trigger) is Some(_) else { continue }
    set_trigger_reaction(db, channel, trigger, agent, "👀", false) catch {
      _ => ()
    }
    if cancelled {
      continue
    }
    let trigger_failed = match decisions.get(trigger.id) {
      Some("unavailable") => true
      Some(_) => false
      None => failed
    }
    let emoji = if trigger_failed { "❌" } else { "✅" }
    set_trigger_reaction(db, channel, trigger, agent, emoji, true) catch {
      _ => ()
    }
  }
}

///|
async fn prompt(
  db : @database.DB,
  queues : @jobs.Queues,
  llm : &@agent_loop.LLM,
  router : @orchestration.Router,
  batch : @orchestration.Eval,
  identity : @channels.RouterName,
  instructions : String,
  purpose : String,
  workers : Json,
  extra : Array[@tools.ToolDefinition],
) -> Unit {
  let journal = @session_journal.PostgresSessionJournal::open(
    db,
    router.session_id,
  )
  @async.with_task_group(group => {
    let tools = @orchestrator_tools.for_eval(db, queues, router, batch, workers)
    tools.append(extra)
    let session = new_router_session(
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
    let ask = async fn(text : String) {
      session.prompt([{ content: [Text(text)], timestamp: @env.now(), }])
      guard session.messages().last()
        is Some(Assistant({ stop_reason: Stop, .. })) else {
        fail("Router did not finish normally")
      }
    }
    ask(context(batch))
    let pending =
      #|SELECT t.id FROM eval_triggers et JOIN triggers t ON t.id=et.trigger_id
      #|WHERE et.eval_id=$1 AND ((t.is_human AND t.addressed IS NOT NULL) OR t.assignment_id IS NOT NULL)
      #|AND NOT EXISTS(SELECT 1 FROM decisions d WHERE d.primary_trigger_id=t.id)
    let missing = db
      .query_all(pending, params=[batch.id])
      .map(r => (r.get(0) : Int64).to_string())
    if !missing.is_empty() {
      ask(
        "Resolve these unanswered required trigger_ids with tools, without repeating committed actions: " +
        missing.join(", "),
      )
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
) -> Unit {
  let settings =
    #|SELECT COALESCE((config->>'router_enabled')::boolean,true),
    #| COALESCE(config->>'router_prompt',''),md5((config - 'inspect' - 'show_progress' - 'purpose')::text || w.descriptions::text),
    #| COALESCE(config->>'purpose',''),w.descriptions,COALESCE(config->'mcp','{}'::jsonb)
    #|FROM channels c JOIN channel_workers w ON w.channel_id=c.id WHERE c.id=$1
  let router = @orchestration.ensure_router(db, channel)
  while true {
    let row = db.query_one(settings, params=[channel])
    guard (row.get(0) : Bool) else { return }
    let instructions : String = row.get(1)
    let policy_version : String = row.get(2)
    let purpose : String = row.get(3)
    guard @orchestration.begin_eval(db, router, policy_version~) is Some(batch) else {
      return
    }
    if !batch.triggers.is_empty() {
      mark_activity_start(db, channel, batch, identity.handle) catch {
        _ => ()
      }
      let outcome : Result[Unit, Error] = try {
        prompt(
          db,
          queues,
          llm,
          router,
          batch,
          identity,
          instructions,
          purpose,
          row.get(4),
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
        let cancelled = @async.is_being_cancelled()
        if last_attempt && !cancelled {
          @orchestration.finish_eval(db, router, batch.id, failed=true)
        }
        if cancelled {
          @async.protect_from_cancel(() => {
            mark_activity_complete(
              db,
              channel,
              batch,
              identity.handle,
              failed=true,
              cancelled~,
            ) catch {
              _ => ()
            }
          })
        } else {
          mark_activity_complete(
            db,
            channel,
            batch,
            identity.handle,
            failed=true,
          ) catch {
            _ => ()
          }
        }
        raise e
      }
    }
    @orchestration.finish_eval(db, router, batch.id)
    if !batch.triggers.is_empty() {
      mark_activity_complete(db, channel, batch, identity.handle, failed=false) catch {
        _ => ()
      }
    }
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
) -> @tasks.TaskHandler {
  @jobs.evaluate.bind((ctx, channel) => {
    @jobs.serialized(db, channel, queues.router, @jobs.evaluate, channel, () => {
      evaluate(
        db,
        queues,
        llm,
        channel,
        identity,
        ctx.attempt >= ctx.task_result.max_attempts,
        mcp,
      )
    })
    Json::null()
  })
}
