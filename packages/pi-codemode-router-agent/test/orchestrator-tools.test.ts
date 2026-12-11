import { assert, describe, it } from "@effect/vitest"
import {
  createOrchestratorTools,
  renderRouterPrompt,
  type RouterOrchestrationClient
} from "../src/index.js"

const recordingClient = () => {
  const calls: Array<{ method: string; input: unknown }> = []
  const record = (method: string) => (input: never) => {
    calls.push({ method, input })
    return Promise.resolve({ ok: true })
  }
  const client: RouterOrchestrationClient = {
    read: record("read"),
    route: record("route"),
    ticketRetry: record("ticketRetry"),
    ticketRequestStatus: record("ticketRequestStatus"),
    ticketNote: record("ticketNote"),
    triggerRequeue: record("triggerRequeue"),
    eval: record("eval"),
    evalRead: record("evalRead"),
    evalDecide: record("evalDecide"),
    reply: record("reply"),
    threadUnsubscribe: record("threadUnsubscribe")
  }
  return { calls, client }
}

interface LooseTool {
  execute(
    toolCallId: string,
    params: unknown,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown
  ): Promise<{
    content: Array<{ type: string; text?: string }>
    structuredContent?: unknown
  }>
}

const execute = (tool: LooseTool, params: unknown) =>
  tool.execute("call-1", params, undefined, undefined, {})

describe("createOrchestratorTools", () => {
  it("registers the exact orchestrator tool names", () => {
    const { client } = recordingClient()
    const names = createOrchestratorTools(client).map((tool) => tool.name)
    assert.deepStrictEqual(names, [
      "orchestrator_read",
      "orchestrator_route",
      "orchestrator_ticket_retry",
      "orchestrator_ticket_request_status",
      "orchestrator_ticket_note",
      "orchestrator_trigger_requeue",
      "orchestrator_eval",
      "orchestrator_eval_read",
      "orchestrator_eval_decide",
      "orchestrator_reply",
      "orchestrator_thread_unsubscribe"
    ])
  })

  it("calls the client method and returns JSON text plus structuredContent", async () => {
    const { calls, client } = recordingClient()
    const tools = createOrchestratorTools(client)
    const route = tools.find((tool) => tool.name === "orchestrator_route")!
    const input = {
      decisions: [{ trigger_id: "1", kind: "ignore", reason: "noise" }]
    }
    const result = await execute(route, input)
    assert.deepStrictEqual(calls, [{ method: "route", input }])
    assert.strictEqual(result.content[0].text, JSON.stringify({ ok: true }))
    assert.deepStrictEqual(result.structuredContent, { ok: true })
  })
})

describe("renderRouterPrompt", () => {
  it("renders inputs and instruction as JSON", () => {
    const rendered = renderRouterPrompt({
      inputs: [{ id: "1", kind: "trigger", text: "hello" }],
      instruction: "judge"
    })
    const parsed = JSON.parse(rendered)
    assert.deepStrictEqual(parsed, {
      inputs: [{ id: "1", kind: "trigger", text: "hello" }],
      instruction: "judge"
    })
  })
})
