import { assert, describe, it } from "@effect/vitest"
import { RouterEvaluator, type WorkspaceDto } from "@ds-tag/control-plane"
import { Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeServerLayer } from "../src/app.js"
import type { ServerConfig } from "../src/config.js"
import { localWorkerLayer } from "../src/LocalWorker.js"

const acceptingEvaluator = Layer.succeed(
  RouterEvaluator,
  RouterEvaluator.of({
    evaluate: (input) =>
      Effect.succeed({
        responseText: JSON.stringify({
          kind: "accept",
          title: "Investigate the failed deploy",
          scope: "Investigate the failed deploy and report the cause",
          summary: "The deploy failure needs triage",
          reason: ["The user directly asked for help"]
        }),
        sessionLogs: [
          {
            entryId: `runtime-event-${input.threadId}`,
            parentEntryId: null,
            entryType: "custom",
            customType: "ds-tag.runtime.message_end",
            role: "assistant",
            content: "accept",
            rawData: {
              type: "custom",
              id: `runtime-event-${input.threadId}`,
              parentId: null,
              timestamp: new Date().toISOString(),
              customType: "ds-tag.runtime.message_end",
              data: { eventType: "message_end", text: "accept" }
            },
            truncated: false,
            entryAt: new Date().toISOString()
          }
        ]
      })
  })
)

const testConfig = (): ServerConfig => ({
  port: 0,
  journalDir: mkdtempSync(join(tmpdir(), "ds-tag-journals-")),
  routerPollMs: 50,
  schedulerPollMs: 25,
  routerPolicyVersion: "policy-v1",
  workerBackend: "local"
})

const getJson = Effect.fnUntraced(function* <A>(url: string) {
  const response = yield* Effect.tryPromise({
    try: () => fetch(url),
    catch: (cause) => cause
  })
  const body = (yield* Effect.tryPromise({
    try: () => response.json(),
    catch: (cause) => cause
  })) as A
  return { status: response.status, body }
})

const serverPort = (server: { readonly address: unknown }): number => {
  const address = server.address as {
    readonly _tag?: string
    readonly port?: number
  }
  if (address._tag === "InetAddressV4" || address._tag === "InetAddressV6") {
    if (address.port !== undefined) return address.port
  }
  throw new Error("Expected an internet test server address")
}

const postJson = Effect.fnUntraced(function* <A>(
  url: string,
  payload: unknown
) {
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      }),
    catch: (cause) => cause
  })
  const body = (yield* Effect.tryPromise({
    try: () => response.json(),
    catch: (cause) => cause
  })) as A
  return { status: response.status, body }
})

describe("server end-to-end loop", () => {
  it.live(
    "turns a web message into a finished assignment visible in the workspace",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            makeServerLayer(testConfig(), {
              evaluatorLayer: acceptingEvaluator,
              workerLayer: localWorkerLayer()
            })
          )
          const server = Context.get(context, HttpServer.HttpServer)
          const baseUrl = `http://127.0.0.1:${serverPort(server)}`

          const health = yield* Effect.tryPromise({
            try: async () => (await fetch(`${baseUrl}/health`)).status,
            catch: (cause) => cause
          })
          assert.strictEqual(health, 204)

          const seeded = yield* getJson<WorkspaceDto>(
            `${baseUrl}/api/workspace`
          )
          assert.strictEqual(seeded.status, 200)
          assert.strictEqual(seeded.body.channels.length, 5)
          assert.deepStrictEqual(
            seeded.body.channels.map((channel) => channel.name),
            ["general", "agents", "incidents", "design", "deployments"]
          )

          const posted = yield* postJson<{
            readonly threadId: string
            readonly triggerId: string
          }>(`${baseUrl}/api/channels/general/messages`, {
            text: "@ds the deploy failed, please investigate"
          })
          assert.strictEqual(posted.status, 200)
          const threadId = posted.body.threadId
          assert.match(threadId, /^[1-9]\d*$/)
          assert.match(posted.body.triggerId, /^[1-9]\d*$/)

          const workspace = yield* Effect.gen(function* () {
            for (let attempt = 0; attempt < 120; attempt++) {
              const result = yield* getJson<WorkspaceDto>(
                `${baseUrl}/api/workspace`
              )
              const assignment = result.body.assignments[0]
              if (assignment !== undefined && assignment.state === "ended") {
                return result.body
              }
              yield* Effect.sleep("100 millis")
            }
            const final = yield* getJson<WorkspaceDto>(
              `${baseUrl}/api/workspace`
            )
            return final.body
          })

          const assignment = workspace.assignments[0]
          assert.strictEqual(assignment?.state, "ended")
          assert.strictEqual(assignment?.reportState, "ready")
          assert.strictEqual(
            assignment?.reportSummary,
            'Completed "Investigate the failed deploy"'
          )
          assert.strictEqual(assignment?.threadId, threadId)
          assert.strictEqual(
            assignment?.mandateScope,
            "Investigate the failed deploy and report the cause"
          )

          const thread = (workspace.threadsByChannel["1"] ?? []).find(
            (candidate) => candidate.id === threadId
          )
          assert.strictEqual(
            thread?.root.body,
            "@ds the deploy failed, please investigate"
          )
          const itemKinds = [
            thread?.root.kind,
            ...(thread?.replies.map((item) => item.kind) ?? [])
          ]
          assert.includeMembers(itemKinds, [
            "trigger",
            "eval",
            "decision",
            "mandate",
            "assignment"
          ])
          const bodies = (thread?.replies ?? []).map((item) => item.body)
          assert.isTrue(
            bodies.some(
              (body) => body.includes("ticket #") && body.includes("accept")
            ),
            "expected a decision item mentioning the created ticket"
          )
          assert.isFalse(
            bodies.some((body) =>
              body.includes('Finished "Investigate the failed deploy"')
            ),
            "worker execution details should stay out of the conversation timeline"
          )

          const roles = workspace.agentSessions.map((session) => session.role)
          assert.includeMembers(roles, ["router", "worker"])

          const reply = yield* postJson<{
            readonly threadId: string
            readonly triggerId: string
          }>(`${baseUrl}/api/threads/${threadId}/replies`, {
            text: "one more log line for the worker"
          })
          assert.strictEqual(reply.status, 200)
          assert.strictEqual(reply.body.threadId, threadId)
        })
      )
  )

  it.live("returns a typed error for an unknown channel", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          makeServerLayer(testConfig(), {
            evaluatorLayer: acceptingEvaluator,
            workerLayer: localWorkerLayer()
          })
        )
        const server = Context.get(context, HttpServer.HttpServer)
        const baseUrl = `http://127.0.0.1:${serverPort(server)}`

        const missing = yield* postJson<{
          readonly type?: string
          readonly title?: string
          readonly status?: number
        }>(`${baseUrl}/api/channels/nope/messages`, { text: "hello" })
        assert.strictEqual(missing.status, 404)
        assert.strictEqual(
          missing.body.type,
          "https://ds-tag.dev/problems/workspace-not-found"
        )
      })
    )
  )
})
