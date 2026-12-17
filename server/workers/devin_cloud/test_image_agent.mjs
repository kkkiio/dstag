import { createInterface } from "node:readline"
import assert from "node:assert/strict"

const [attachmentId, expectedBase64, expectedSize] = process.argv.slice(2)
const sessionId = "image-session"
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
      break
    case "session/prompt": {
      assert.equal(params.sessionId, sessionId)
      assert.ok(Array.isArray(params.prompt))
      assert.equal(params.prompt.length, 2)
      const [textBlock, imageBlock] = params.prompt
      assert.equal(textBlock.type, "text")
      assert.ok(
        textBlock.text.includes(
          `<attachment id="${attachmentId}" name="photo.png" content_type="image/png" size="${expectedSize}"></attachment>`
        )
      )
      assert.ok(textBlock.text.includes("@ds fix the redirect"))
      assert.equal(imageBlock.type, "image")
      assert.equal(imageBlock.mimeType, "image/png")
      assert.equal(imageBlock.data, expectedBase64)
      state("running")
      send({ id, result: {} })
      answer("Screenshot checked")
      state("idle", "end_turn")
      continue
    }
    default:
      throw Error(method)
  }
  send({ id, result })
}
