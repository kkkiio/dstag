import { assert, describe, it } from "@effect/vitest"
import { WorkerAgent } from "@ds-tag/agents-scheduler"
import { Effect } from "effect"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { DevinCloud, devinWorkerAgentLayer } from "../src/index.js"

interface RecordedRequest {
  readonly method?: string
  readonly url?: string
  readonly authorization?: string
  readonly body?: unknown
}

const sessionJson = {
  session_id: "devin-test",
  status: "running",
  status_detail: "working",
  structured_output: {
    state: "progress",
    summary: "working on it"
  },
  created_at: 1,
  updated_at: 2
}

const withTestServer = <A, E, R>(
  use: (input: {
    readonly baseUrl: string
    readonly requests: Array<RecordedRequest>
  }) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const requests: Array<RecordedRequest> = []
    const server = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const server = createServer((request, response) => {
            const chunks: Array<Buffer> = []
            request.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
            request.on("end", () => {
              const rawBody = Buffer.concat(chunks).toString("utf8")
              requests.push({
                method: request.method,
                url: request.url,
                authorization: request.headers.authorization,
                body: rawBody.length > 0 ? JSON.parse(rawBody) : undefined
              })

              response.setHeader("content-type", "application/json")
              if (
                request.method === "POST" &&
                request.url === "/v3/organizations/org-1/sessions"
              ) {
                response.end(JSON.stringify(sessionJson))
                return
              }
              if (
                request.method === "GET" &&
                request.url === "/v3/organizations/org-1/sessions/devin-test"
              ) {
                response.end(JSON.stringify(sessionJson))
                return
              }
              if (
                request.method === "POST" &&
                request.url ===
                  "/v3/organizations/org-1/sessions/devin-test/messages"
              ) {
                response.end(JSON.stringify(sessionJson))
                return
              }
              if (
                request.method === "GET" &&
                request.url?.startsWith(
                  "/v3/organizations/org-1/sessions/devin-test/messages"
                )
              ) {
                response.end(
                  JSON.stringify({
                    items: [
                      {
                        event_id: "event-1",
                        source: "devin",
                        message: "progress update",
                        created_at: 3
                      }
                    ],
                    end_cursor: "cursor-1",
                    has_next_page: false
                  })
                )
                return
              }
              response.statusCode = 404
              response.end(JSON.stringify({ detail: "not found" }))
            })
          })
          await new Promise<void>((resolve, reject) => {
            server.once("error", reject)
            server.listen(0, "127.0.0.1", () => resolve())
          })
          return server
        },
        catch: (cause) => cause
      }),
      (server: Server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.close(() => resolve())
            })
        )
    )

    const address = server.address() as AddressInfo
    return yield* use({
      baseUrl: `http://127.0.0.1:${address.port}`,
      requests
    })
  })

describe("DevinCloud", () => {
  it.live("creates sessions and lists messages through the REST API", () =>
    withTestServer(({ baseUrl, requests }) =>
      Effect.gen(function* () {
        const layer = DevinCloud.layer({
          apiKey: "cog_test",
          orgId: "org-1",
          baseUrl
        })

        const result = yield* Effect.gen(function* () {
          const devin = yield* DevinCloud
          const session = yield* devin.createSession({
            prompt: "hello",
            repos: ["deepseek-ai/ds-tag"],
            resumable: true
          })
          const messages = yield* devin.listMessages(session.session_id)
          return { session, messages }
        }).pipe(Effect.provide(layer))

        assert.strictEqual(result.session.session_id, "devin-test")
        assert.strictEqual(result.messages.items[0]?.event_id, "event-1")
        assert.strictEqual(requests[0]?.authorization, "Bearer cog_test")
        assert.deepStrictEqual(
          (requests[0]?.body as { repos?: unknown }).repos,
          ["deepseek-ai/ds-tag"]
        )
      })
    )
  )

  it.live("implements WorkerAgent start, send, and observe", () =>
    withTestServer(({ baseUrl, requests }) =>
      Effect.gen(function* () {
        const layer = devinWorkerAgentLayer({
          apiKey: "cog_test",
          orgId: "org-1",
          baseUrl
        })

        const result = yield* Effect.gen(function* () {
          const worker = yield* WorkerAgent
          const started = yield* worker.start({
            assignmentId: "assignment-1",
            ticketId: "ticket-1",
            title: "Investigate",
            mandateScope: "Investigate the issue",
            inputs: [
              {
                id: "input-1",
                kind: "text",
                text: "Please investigate"
              }
            ]
          })
          yield* worker.send(started.binding, {
            id: "input-2",
            kind: "note",
            text: "Additional context"
          })
          const observation = yield* worker.observe(started.binding)
          return { started, observation }
        }).pipe(Effect.provide(layer))

        assert.strictEqual(result.started.binding.type, "devin")
        assert.strictEqual(result.started.binding.id, "devin-test")
        assert.strictEqual(result.observation.status, "running")
        assert.deepStrictEqual(result.observation.report, {
          state: "progress",
          summary: "working on it"
        })
        assert.strictEqual(
          result.observation.messages[0]?.text,
          "progress update"
        )
        assert.strictEqual(result.observation.cursor, "cursor-1")

        const createBody = requests[0]?.body as Record<string, unknown>
        assert.strictEqual(createBody.structured_output_required, true)
        assert.strictEqual(typeof createBody.prompt, "string")
        assert.match(createBody.prompt as string, /Investigate the issue/)
        assert.match(
          (requests[1]?.body as { message: string }).message,
          /Additional context/
        )
      })
    )
  )
})
