import { createInterface } from "node:readline"
import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"

const sessionId = "cloud-session"
const file = process.argv[2]
const history = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []
let configured = false
let cancelled = false
function send(frame) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
}
function update(update) {
  send({ method: "session/update", params: { sessionId, update } })
}
function state(state, stopReason) {
  update({ sessionUpdate: "state_update", state, stopReason })
}
function answer(text) {
  update({ sessionUpdate: "agent_message", content: [{ type: "text", text }] })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line)
  let result = {}
  switch (method) {
    case "initialize":
      assert.equal(params.protocolVersion, 2)
      result = { protocolVersion: 2, capabilities: {} }
      break
    case "session/new":
      result = { sessionId }
      break
    case "session/set_config_option":
      assert.equal(params.configId, "devin_version")
      assert.equal(params.value, "devin-swe21-high")
      configured = true
      break
    case "session/resume":
      assert.equal(params.sessionId, sessionId)
      if (params.replayFrom) {
        assert.equal(params.replayFrom.type, "start")
        for (const { key, text } of history) {
          update({
            sessionUpdate: "user_message_chunk",
            _meta: { "cognition.ai/clientMessageId": key }
          })
          if (history.length === 1) {
            state("running")
            send({ id, result })
            answer("Checking the redirect")
            await new Promise(resolve => setImmediate(resolve))
            answer(text)
            state("idle", "end_turn")
          } else {
            answer(text)
          }
        }
        if (history.length === 1) continue
      }
      state("idle")
      break
    case "session/prompt": {
      assert.equal(params.sessionId, sessionId)
      const prompt = params.prompt[0].text
      const tag = name => {
        const match = prompt.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))
        assert.ok(match, `missing ${name}`)
        return match[1]
      }
      const job = {
        channel_purpose: tag("channel_purpose"),
        mandate: tag("mandate"),
        inputs: [
          ...prompt.matchAll(
            /<input\s[^>]*>\s*<input_text>([\s\S]*?)<\/input_text>\s*<\/input>/g
          )
        ].map(match => ({ text: match[1] }))
      }
      if (job.mandate === "@ds quick check") {
        state("running")
        send({ id, result })
        answer("All clear")
        state("idle", "end_turn")
        continue
      }
      if (job.mandate === "@ds investigate") {
        state("running")
        send({ id, result })
        update({
          sessionUpdate: "tool_call",
          title: "shell",
          content: [{ type: "text", text: "ls -la" }]
        })
        answer("Private diagnostic")
        state("idle", "error")
        continue
      }
      assert.equal(job.channel_purpose, "Browser compatibility")
      assert.equal(job.mandate, "@ds fix the redirect")
      assert.equal(job.inputs.length, 1)
      assert.equal(job.inputs[0].text, configured ? job.mandate : "Also check Safari")
      const key = params._meta["cognition.ai/clientMessageId"]
      assert.ok(key && key === params.idempotencyKey)
      history.push({ key, text: configured ? "Redirect checked" : "Safari checked" })
      writeFileSync(file, JSON.stringify(history))
      state("running")
      if (!configured) send({ id, result: { _meta: {} } })
      process.stdout.end(() => process.exit(0))
      break
    }
    case "session/cancel":
      cancelled = true
      continue
    case "session/close":
      assert.ok(cancelled)
      assert.equal(history.length, 2)
      break
    default:
      throw Error(method)
  }
  send({ id, result })
}
