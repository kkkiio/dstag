///|
/// Connects an authorized Assignment to the isolated Pi RPC service.
pub(all) struct ServerAgent {
  db : @database.DB
  url : String
  token : String
  key_secret : String
}

///|
pub impl @worker_scheduler.Agent for ServerAgent with fn run(self, turn, bind~) {
  let grant =
    #|SELECT pgp_sym_decrypt(g.encrypted_key,$2::text)
    #|FROM server_agent_grants g JOIN channel_workers w USING(channel_id)
    #|WHERE g.channel_id=$1 AND 'server_agent'=ANY(w.enabled)
  guard self.db.query_opt(grant, params=[turn.channel, self.key_secret])
    is Some(row) else {
    fail("Server Agent is not authorized for this Channel")
  }
  let api_key : String? = row.get(0)
  let session = turn.assignment.to_string()
  if turn.remote is None {
    bind(session)
  }
  let data : Json = {
    "session": session,
    "channel": turn.channel.to_string(),
    "input": turn.ids[0].to_string(),
    "key": api_key,
    "task": {
      "title": turn.title,
      "channel_purpose": turn.purpose,
      "mandate": turn.scope,
      "inputs": turn.inputs,
    },
  }
  let (res, body) = @http.post(self.url + "/run", data.stringify(), headers={
    "content-type": "application/json",
    "authorization": "Bearer " + self.token,
  })
  guard res.code == 200 &&
    body.json() is { "text": String(text), .. } &&
    !text.trim().is_empty() else {
    fail("Server Agent request failed (HTTP \{res.code})")
  }
  text
}

///|
pub impl @worker_scheduler.Agent for ServerAgent with fn terminate(self, remote) {
  let data : Json = { "session": remote }
  let (res, _) = @http.post(self.url + "/cancel", data.stringify(), headers={
    "content-type": "application/json",
    "authorization": "Bearer " + self.token,
  })
  guard res.code == 200 else { fail("Could not cancel Server Agent") }
}
