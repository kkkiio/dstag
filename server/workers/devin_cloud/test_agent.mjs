import { createInterface } from "node:readline"
import assert from "node:assert/strict"

const sessionId = "cloud-session"
let loaded = false
let configured = false
let cancelled = false
function send(frame) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line)
  let result = {}
  switch (method) {
    case "initialize":
      result = { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      break
    case "session/new":
      result = { sessionId }
      break
    case "session/set_config_option":
      assert.equal(params.configId, "devin_version")
      assert.equal(params.value, "devin-swe21-high")
      configured = true
      break
    case "session/load":
      assert.equal(params.sessionId, sessionId)
      loaded = true
      break
    case "session/prompt": {
      assert.equal(params.sessionId, sessionId)
      assert.ok(configured || loaded)
      const job = JSON.parse(params.prompt[0].text.split("\n").at(-1))
      if (job.mandate === "@ds investigate") {
        send({ id, error: { code: -32000, message: "Private diagnostic" } })
        continue
      }
      assert.equal(job.channel_purpose, "Browser compatibility")
      assert.equal(job.mandate, "@ds fix the redirect")
      assert.equal(job.inputs.length, 1)
      assert.equal(
        job.inputs[0].text,
        loaded ? "Also check Safari" : job.mandate
      )
      for (const text of [loaded ? "Safari" : "Redirect", " checked"]) {
        send({
          method: "session/update",
          params: {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text }
            }
          }
        })
      }
      result = { stopReason: "end_turn" }
      break
    }
    case "session/cancel":
      cancelled = true
      continue
    case "session/close":
      assert.ok(loaded && cancelled)
      break
    default:
      throw Error(method)
  }
  send({ id, result })
}
