///|
fn message(text : String) -> Json {
  {
    "sessionUpdate": "agent_message",
    "content": [{ "type": "text", "text": text }],
  }
}

///|
async test "an active resumed session delivers the final reply after progress" {
  let watch = Watch::new(Some("s"), Some("k"), true)
  watch.update("s", { "sessionUpdate": "state_update", "state": "running" })
  watch.update("s", message("Checking"))
  watch.update("s", message("Ready"))
  watch.update("elsewhere", message("unrelated"))
  watch.update("s", {
    "sessionUpdate": "state_update",
    "state": "idle",
    "stopReason": "end_turn",
  })
  assert_eq(watch.result(fresh=false, can_replay=true), Some("Ready"))
}

///|
async test "an idle snapshot needs history to recover a missed reply" {
  let watch = Watch::new(Some("s"), Some("k"), true)
  watch.update("s", { "sessionUpdate": "state_update", "state": "idle" })
  assert_eq(watch.result(fresh=false, can_replay=true), None)
}

///|
test "replayed answers belong to the matching submission" {
  let watch = Watch::new(Some("s"), Some("k"), false)
  watch.update("s", {
    "sessionUpdate": "user_message_chunk",
    "_meta": { "cognition.ai/clientMessageId": "another" },
  })
  watch.update("s", message("Old response"))
  assert_false(watch.matched)
  assert_eq(watch.answer, "")
  watch.update("s", {
    "sessionUpdate": "user_message_chunk",
    "_meta": { "cognition.ai/clientMessageId": "k" },
  })
  watch.update("s", message("Current response"))
  assert_true(watch.matched)
  assert_eq(watch.answer, "Current response")
}

///|
async test "a failed turn cannot publish a progress message as a result" {
  let watch = Watch::new(Some("s"), Some("k"), true)
  watch.update("s", message("Starting"))
  watch.update("s", {
    "sessionUpdate": "state_update",
    "state": "idle",
    "stopReason": "error",
  })
  ignore(watch.result(fresh=true, can_replay=false)) catch {
    @worker_scheduler.WorkerStopped(_) => return
    e => raise e
  }
  fail("Expected terminal failure")
}
