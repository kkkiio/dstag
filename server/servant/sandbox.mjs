import { createInterface } from "node:readline"
import {
  loadQuickJSWasm,
  serveCodemodeRemote
} from "@earendil-works/pi-codemode"

const lines = createInterface({ input: process.stdin })
const pending = new Map()
const wasm = loadQuickJSWasm()

async function exchange(messages) {
  const call = messages.find((message) => message.type === "call")
  process.stdout.write(JSON.stringify(messages) + "\n")
  return call ? new Promise((resolve) => pending.set(call.id, resolve)) : null
}

let running = false
for await (const line of lines) {
  const message = JSON.parse(line)
  if (!running) {
    running = true
    Promise.resolve(serveCodemodeRemote(message, exchange, { wasm }))
      .catch(() => process.exit(1))
      .finally(() => lines.close())
  } else if (message.type === "result") {
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  }
}
