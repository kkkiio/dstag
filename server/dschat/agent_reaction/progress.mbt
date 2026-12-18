///|
/// Parses an opaque Source locator, a thread key or a message id, into the
/// dschat message id. Locators of other Sources do not parse and are
/// ignored.
fn root_message(raw : String) -> Int64? {
  Some(@string.parse_int64(raw)) catch {
    _ => None
  }
}

///|
/// Sets or clears the typing indicator of one root message without
/// touching its progress state. Unknown messages are ignored.
async fn set_typing(
  db : @database.DB,
  channel : Int64,
  key : String,
  on~ : Bool,
) -> Unit {
  guard root_message(key) is Some(id) else { return }
  let sql =
    #|INSERT INTO dschat_message_progress(message_id,channel_id,typing,updated_at)
    #|VALUES ($1,$2,$3,now())
    #|ON CONFLICT (message_id) DO UPDATE SET typing=EXCLUDED.typing,updated_at=now()
    #|WHERE dschat_message_progress.typing IS DISTINCT FROM EXCLUDED.typing
  ignore(db.execute(sql, params=[id, channel, on]))
}

///|
/// Sets the progress state of one root message without touching its typing
/// indicator. Unknown messages are ignored.
async fn set_state(
  db : @database.DB,
  channel : Int64,
  key : String,
  state : @orchestration.Progress,
) -> Unit {
  guard root_message(key) is Some(id) else { return }
  let value = match state {
    Working => "working"
    Complete => "complete"
    Failed => "failed"
    Stopped => "stopped"
  }
  let sql =
    #|INSERT INTO dschat_message_progress(message_id,channel_id,state,updated_at)
    #|VALUES ($1,$2,$3,now())
    #|ON CONFLICT (message_id) DO UPDATE SET state=EXCLUDED.state,updated_at=now()
    #|WHERE dschat_message_progress.state IS DISTINCT FROM EXCLUDED.state
  ignore(db.execute(sql, params=[id, channel, value]))
}

///|
/// Clears every typing indicator so a restarted process leaves no stale
/// presence behind. Call once before Router workers start; resumed Evals
/// re-mark their own typing.
pub async fn sweep(db : @database.DB) -> Unit {
  ignore(
    db.execute(
      "UPDATE dschat_message_progress SET typing=false,updated_at=now() WHERE typing",
    ),
  )
}

///|
/// The dschat presentation sink for dstag Eval events: agent presence is
/// mirrored as reactions on each Trigger's message, while a per-root-message
/// projection keeps the progress state and typing indicator owned by dschat.
pub struct Presence {}

///|
/// The dschat presence sink as a `ProgressSink` object for worker wiring.
pub fn sink() -> &@orchestration.ProgressSink {
  Presence::{ }
}

///|
pub impl @orchestration.ProgressSink for Presence with fn eval_started(
  _self,
  db,
  channel,
  agent,
  targets,
) {
  for target in targets {
    if target.message is Some(raw) && root_message(raw) is Some(id) {
      set_agent_reaction(db, channel, id, agent, "👀", true) catch {
        _ => ()
      }
    }
    if target.addressed && target.thread is Some(key) {
      set_typing(db, channel, key, on=true) catch {
        _ => ()
      }
    }
  }
}

///|
pub impl @orchestration.ProgressSink for Presence with fn eval_decided(
  _self,
  db,
  channel,
  agent,
  outcomes,
) {
  for outcome in outcomes {
    if outcome.target.message is Some(raw) && root_message(raw) is Some(id) {
      set_agent_reaction(db, channel, id, agent, "👀", false) catch {
        _ => ()
      }
      match outcome.succeeded {
        Some(true) =>
          set_agent_reaction(db, channel, id, agent, "✅", true) catch {
            e => println("DBG check error \{e}")
          }
        Some(false) =>
          set_agent_reaction(db, channel, id, agent, "❌", true) catch {
            _ => ()
          }
        None => ()
      }
    }
    if outcome.target.thread is Some(key) {
      if outcome.closed {
        set_typing(db, channel, key, on=false) catch {
          _ => ()
        }
      }
      if outcome.state is Some(state) {
        set_state(db, channel, key, state) catch {
          _ => ()
        }
      }
    }
  }
}

///|
pub impl @orchestration.ProgressSink for Presence with fn input_failed(
  _self,
  db,
  channel,
  threads,
) {
  for key in threads {
    set_state(db, channel, key, Failed) catch {
      _ => ()
    }
  }
}

///|
/// Clears presence signals dstag no longer owes one Channel: typing
/// indicators on root messages outside the active set and agent eyes on
/// messages outside it. Presence inside the set is kept untouched and
/// terminal reactions and progress states are never modified. Raises only
/// when dstag cannot answer; the caller treats this as best-effort.
pub async fn verify_presence(db : @database.DB, channel : Int64) -> Unit {
  let active = @orchestration.active_presence(db, channel)
  let roots : Array[String] = []
  for key in active.threads {
    if root_message(key) is Some(_) {
      roots.push(key)
    }
  }
  let typing =
    #|UPDATE dschat_message_progress SET typing=false,updated_at=now()
    #|WHERE channel_id=$1 AND typing
    #|AND message_id NOT IN (SELECT jsonb_array_elements_text($2::text::jsonb)::bigint)
  ignore(
    db.execute(typing, params=[
      channel,
      Json::array(roots.map(root => Json::string(root))).stringify(),
    ]),
  )
  let eyes : Array[String] = []
  for raw in active.messages {
    if root_message(raw) is Some(_) {
      eyes.push(raw)
    }
  }
  let stale_eyes =
    #|DELETE FROM dschat_message_reactions r
    #|USING dschat_messages m
    #|WHERE r.message_id=m.id AND m.channel_id=$1
    #|AND r.actor_type='agent' AND r.emoji='👀'
    #|AND r.message_id NOT IN (SELECT jsonb_array_elements_text($2::text::jsonb)::bigint)
  ignore(
    db.execute(stale_eyes, params=[
      channel,
      Json::array(eyes.map(id => Json::string(id))).stringify(),
    ]),
  )
}
