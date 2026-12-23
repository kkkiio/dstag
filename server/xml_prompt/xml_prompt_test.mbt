///|
test "worker task prompt renders pseudo-xml sections" {
  let prompt = @xml_prompt.worker_task_prompt(
    assignment=42,
    title="Redirect",
    channel_purpose="Browser compatibility",
    brief="@ds fix the redirect",
    events=[
      {
        "id": "7",
        "kind": "source_event",
        "human": true,
        "text": "first line\nsecond line",
      },
    ],
    environment=Some({ "working_directory": "/repo" }),
    instructions="Work within this Ticket.\nReturn findings to Servant.",
  )
  inspect(
    prompt,
    content=(
      #|<worker_task assignment="42">
      #|  <instructions>
      #|    Work within this Ticket.
      #|    Return findings to Servant.
      #|  </instructions>
      #|  <title>Redirect</title>
      #|  <channel_purpose>Browser compatibility</channel_purpose>
      #|  <brief>@ds fix the redirect</brief>
      #|  <environment>
      #|    <working_directory>/repo</working_directory>
      #|  </environment>
      #|  <events>
      #|    <event id="7" kind="source_event" human="true">
      #|      <event_text>
      #|        first line
      #|        second line
      #|      </event_text>
      #|    </event>
      #|  </events>
      #|</worker_task>
    ),
  )
}

///|
test "worker task prompt renders attachment metadata under its event" {
  let prompt = @xml_prompt.worker_task_prompt(
    assignment=42,
    title="Redirect",
    channel_purpose="",
    brief="@ds inspect screenshot",
    events=[
      {
        "id": "7",
        "kind": "source_event",
        "human": true,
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
      #|  <brief>@ds inspect screenshot</brief>
      #|  <events>
      #|    <event id="7" kind="source_event" human="true">
      #|      <event_text>@ds inspect screenshot</event_text>
      #|      <attachment id="att-1" name="photo.png" content_type="image/png" size="12"></attachment>
      #|    </event>
      #|  </events>
      #|</worker_task>
    ),
  )
}

///|
test "servant batch context renders pseudo-xml events and tickets" {
  let batch : @orchestration.Batch = {
    thread_id: 3,
    channel_id: 2,
    max_event_id: 4,
    events: [
      {
        id: 4,
        thread_id: 3,
        channel_id: 2,
        kind: "source_event",
        actor: Some("ziheng"),
        is_human: true,
        addressed: Some("mention"),
        content: "first line\nsecond line",
        occurred_at: "2026-12-16T18:59:00Z",
        message_id: None,
        assignment_id: None,
        request_id: None,
      },
    ],
    tickets: [
      {
        id: 5,
        title: "Fix redirect",
        brief: "@ds fix the redirect",
        status: "open",
        outcome: None,
        origin_event_id: 4,
      },
    ],
  }
  inspect(
    @xml_prompt.batch_context(batch),
    content=(
      #|<servant_batch thread="3" last_event="4">
      #|  <events>
      #|    <event id="4" kind="source_event" human="true" addressed="true" required="true" time="2026-12-16T18:59:00Z">
      #|      <actor>ziheng</actor>
      #|      <event_text>
      #|        first line
      #|        second line
      #|      </event_text>
      #|    </event>
      #|  </events>
      #|  <tickets>
      #|    <ticket id="5" status="open" event="4">
      #|      <title>Fix redirect</title>
      #|      <brief>@ds fix the redirect</brief>
      #|    </ticket>
      #|  </tickets>
      #|</servant_batch>
    ),
  )
}
