///|
async test "log records, deduplicates and bounds memory rows" {
  with_memory_channels((db, alpha, _beta) => {
    @memory.log(db, alpha, "router-write", "user", "hello world")
    @memory.log(db, alpha, "router-write", "user", "hello world")
    @memory.log(db, alpha, "router-write", "assistant", "hi there")
    @memory.log(db, alpha, "router-write", "toolcall", "skipped")
    @memory.log(db, alpha, "router-write", "user", "")
    @memory.log(
      db,
      alpha,
      "router-write",
      "toolResult",
      Array::make(9000, "x").join(""),
    )
    let rows = db
      .query_all(
        "SELECT role, length(content) FROM memory_raw_logs WHERE channel_id=$1 AND session_key='router-write' ORDER BY id",
        params=[alpha],
      )
      .map(row => ((row.get(0) : String), (row.get(1) : Int32)))
    assert_eq(rows, [("user", 11), ("assistant", 8), ("toolResult", 8192)])
  })
}

///|
async test "session_alias resolves the agent session key" {
  with_memory_channels((db, alpha, _beta) => {
    let session : Int64 = db
      .query_one(
        "INSERT INTO agent_sessions(channel_id,alias,role) VALUES($1,'servant-alias-test','servant') RETURNING id",
        params=[alpha],
      )
      .get(0)
    assert_eq(@memory.session_alias(db, session), "servant-alias-test")
  })
}

///|
async test "mirror captures user, assistant and tool-result text" {
  with_memory_channels((db, alpha, _beta) => {
    let llm = @faux.FauxLLM()
    llm.append_responses([
      @faux.faux_message(
        [@faux.faux_tool_call("probe", {})],
        stop_reason=ToolUse,
      ),
      @faux.faux_message([@faux.faux_text("done")]),
    ])
    let registry = @tools.ToolRegistry()
    registry.register_tool(
      @tools.ToolDefinition::new(
        name="probe",
        description="Returns a fixed result",
        parameters={
          "type": "object",
          "properties": {},
          "required": [],
          "additionalProperties": false,
        },
        execute=(_, _, _) => {
          content: [Text("probe output")],
          details: {},
          is_error: false,
          structured_content: None,
          usage: None,
        },
      ),
    )
    let session = @agent_session.AgentSession(
      llm,
      journal=@agent_session.InMemorySessionJournal(),
      tool_registry=registry,
      active_tools=["probe"],
    )
    session.subscribe(@memory.mirror(db, alpha, "router-mirror"))
    session.prompt([{ content: [Text("user asks")], timestamp: @env.now(), }])
    guard session.messages().last()
      is Some(Assistant({ stop_reason: Stop, .. })) else {
      fail("session did not finish normally")
    }
    let rows = db
      .query_all(
        "SELECT role, content FROM memory_raw_logs WHERE channel_id=$1 AND session_key='router-mirror' ORDER BY id",
        params=[alpha],
      )
      .map(row => ((row.get(0) : String), (row.get(1) : String)))
    assert_eq(rows, [
      ("user", "user asks"),
      ("toolResult", "probe output"),
      ("assistant", "done"),
    ])
  })
}
