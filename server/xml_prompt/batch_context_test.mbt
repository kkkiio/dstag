///|
fn sample_batch(attempt : Int32) -> @orchestration.Batch {
  {
    thread_id: 1,
    channel_id: 1,
    first_event_id: 1,
    max_event_id: 1,
    attempt_id: 1,
    attempt,
    events: [],
    tickets: [],
  }
}

///|
test "batch context includes attempt only on retry" {
  assert_false(@xml_prompt.batch_context(sample_batch(1)).contains("attempt="))
  let retry = @xml_prompt.batch_context(sample_batch(2))
  assert_true(retry.contains("attempt=\"2\""))
}
