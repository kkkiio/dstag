///|
test "worker task prompt renders pseudo-xml sections" {
  let prompt = @xml_prompt.worker_task_prompt(
    assignment=42,
    title="Redirect",
    channel_purpose="Browser compatibility",
    mandate="@ds fix the redirect",
    inputs=[
      {
        "id": "7",
        "kind": "trigger",
        "context": false,
        "text": "first line\nsecond line",
      },
    ],
    environment=Some({ "working_directory": "/repo" }),
    instructions="Work within this mandate.\nReturn findings to the Router.",
  )
  inspect(
    prompt,
    content=(
      #|<worker_task assignment="42">
      #|  <instructions>
      #|    Work within this mandate.
      #|    Return findings to the Router.
      #|  </instructions>
      #|  <title>Redirect</title>
      #|  <channel_purpose>Browser compatibility</channel_purpose>
      #|  <mandate>@ds fix the redirect</mandate>
      #|  <environment>
      #|    <working_directory>/repo</working_directory>
      #|  </environment>
      #|  <inputs>
      #|    <input id="7" kind="trigger" context="false">
      #|      <input_text>
      #|        first line
      #|        second line
      #|      </input_text>
      #|    </input>
      #|  </inputs>
      #|</worker_task>
    ),
  )
}

///|
test "worker task prompt renders attachment metadata under its input" {
  let prompt = @xml_prompt.worker_task_prompt(
    assignment=42,
    title="Redirect",
    channel_purpose="",
    mandate="@ds inspect screenshot",
    inputs=[
      {
        "id": "7",
        "kind": "trigger",
        "context": false,
        "text": "@ds inspect screenshot",
        "attachments": [
          {
            "id": "att-1",
            "name": "photo.png",
            "content_type": "image/png",
            "size": 12,
          },
        ],
      },
    ],
  )
  inspect(
    prompt,
    content=(
      #|<worker_task assignment="42">
      #|  <title>Redirect</title>
      #|  <mandate>@ds inspect screenshot</mandate>
      #|  <inputs>
      #|    <input id="7" kind="trigger" context="false">
      #|      <input_text>@ds inspect screenshot</input_text>
      #|      <attachment id="att-1" name="photo.png" content_type="image/png" size="12"></attachment>
      #|    </input>
      #|  </inputs>
      #|</worker_task>
    ),
  )
}

///|
test "eval context renders pseudo-xml triggers" {
  let batch : @orchestration.Eval = {
    id: 1,
    channel_id: 2,
    thread_id: 3,
    policy_version: "v1",
    triggers: [
      {
        id: 4,
        kind: "source_event",
        thread_id: Some(3),
        ticket_id: Some(5),
        assignment_id: Some(6),
        request_id: Some(7),
        actor: Some("ziheng"),
        is_human: true,
        addressed: Some(Mention),
        content: "first line\nsecond line",
        occurred_at: "2026-12-16T18:59:00Z",
        message_id: None,
      },
    ],
  }
  let facts : @orchestration.EvalFacts = {
    tickets: [
      {
        id: 5,
        title: "Fix redirect",
        scope: "@ds fix the redirect",
        status: "open",
        outcome: None,
        subscriptions: [{ thread_id: 3, kind: "origin", }],
      },
    ],
    tickets_total: 1,
    triggers: [
      {
        trigger_id: 4,
        handed_back: [{ ticket_id: 5, reason: "out of scope", }],
        delivered_to: [5],
      },
    ],
  }
  inspect(
    @xml_prompt.eval_context(batch, facts~),
    content=(
      #|<eval id="1" thread="3">
      #|  <triggers>
      #|    <trigger id="4" kind="source_event" thread="3" ticket="5" assignment="6" request="7" human="true" addressed="true" required="true" time="2026-12-16T18:59:00Z">
      #|      <actor>ziheng</actor>
      #|      <trigger_text>
      #|        first line
      #|        second line
      #|      </trigger_text>
      #|      <handed_back>
      #|        <ticket id="5" reason="out of scope"></ticket>
      #|      </handed_back>
      #|      <delivered_to>
      #|        <ticket id="5"></ticket>
      #|      </delivered_to>
      #|    </trigger>
      #|  </triggers>
      #|  <tickets total="1">
      #|    <ticket id="5" status="open">
      #|      <title>Fix redirect</title>
      #|      <scope>@ds fix the redirect</scope>
      #|      <subscriptions>
      #|        <subscription thread="3" kind="origin"></subscription>
      #|      </subscriptions>
      #|    </ticket>
      #|  </tickets>
      #|</eval>
    ),
  )
}

///|
test "unresolved followup renders pseudo-xml instructions" {
  inspect(
    @xml_prompt.unresolved_followup(["12", "18"]),
    content=(
      #|<router_followup kind="unresolved_required_triggers">
      #|  <instruction>Resolve these unanswered required trigger_ids with tools, without repeating committed actions.</instruction>
      #|  <trigger_ids>
      #|    <trigger_id>12</trigger_id>
      #|    <trigger_id>18</trigger_id>
      #|  </trigger_ids>
      #|</router_followup>
    ),
  )
}
