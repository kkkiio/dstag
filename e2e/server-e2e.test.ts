import { assert, layer } from "@effect/vitest"
import {
  RouterEvaluator,
  RouterEvaluatorError,
  RouterOrchestration,
  type ChannelSettings,
  type WorkspaceDto
} from "@dstag/control-plane"
import { PgliteClient } from "@effect/sql-pglite"
import type { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
import { simpleParser, type ParsedMail } from "mailparser"
import { Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { SqlClient } from "effect/sql"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SMTPServer } from "smtp-server"
import { makeServerLayer } from "../apps/server/src/app.js"
import type { ServerConfig } from "../apps/server/src/config.js"
import { localWorkerLayer } from "../apps/server/src/LocalWorker.js"
import { migratedPgliteLayer, resetTestDatabase } from "./pglite.js"
import { serverSchemaSql } from "./schema.js"

const SharedSqlLive = migratedPgliteLayer(serverSchemaSql)

const evaluationInstructions: Array<string | undefined> = []

const acceptingEvaluator = Layer.effect(
  RouterEvaluator,
  Effect.gen(function* () {
    const orchestration = yield* RouterOrchestration
    return RouterEvaluator.of({
      evaluate: (input) =>
        Effect.gen(function* () {
          evaluationInstructions.push(input.instruction)
          yield* orchestration
            .route({
              channelId: input.channelId,
              routerSessionId: input.routerSessionId,
              decisions: [
                {
                  trigger_id: input.primaryTriggerId,
                  kind: "accept",
                  title: "Investigate the failed deploy",
                  worktree_name: "investigate-deploy",
                  acknowledgement:
                    'I\'ll look into "Investigate the failed deploy" and report back here.'
                }
              ]
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new RouterEvaluatorError({
                    operation: "evaluate",
                    message: `accepting evaluator route failed: ${cause instanceof Error ? cause.message : String(cause)}`,
                    cause
                  })
              )
            )
          const entryAt = new Date().toISOString()
          return {
            responseText: "accepted through orchestrator_route",
            sessionLogs: [
              {
                entryId: `runtime-event-${input.threadId}`,
                parentEntryId: null,
                entryType: "custom",
                customType: "dstag.runtime.message_end",
                role: "assistant",
                content: "accept",
                rawData: {
                  type: "custom",
                  id: `runtime-event-${input.threadId}`,
                  parentId: null,
                  timestamp: entryAt,
                  customType: "dstag.runtime.message_end",
                  data: { eventType: "message_end", text: "accept" }
                },
                truncated: false,
                entryAt
              }
            ]
          }
        })
    })
  })
)

const testConfig = (): ServerConfig => ({
  port: 0,
  betterAuth: {
    baseURL: "http://localhost",
    trustedOrigins: ["http://localhost:5173"],
    email: { from: "DS Chat <test@example.com>" }
  },
  journalDir: mkdtempSync(join(tmpdir(), "dstag-journals-")),
  routerPollMs: 10,
  schedulerPollMs: 5,
  routerPolicyVersion: "policy-v1",
  workerBackend: "local"
})

const authTestConfig = (
  databaseUrl: string,
  smtpUrl: string
): ServerConfig => ({
  ...testConfig(),
  databaseUrl,
  betterAuth: {
    secret: "test-secret-test-secret-test-secret",
    baseURL: "http://localhost:3000",
    trustedOrigins: ["http://localhost:5173"],
    email: {
      from: "DS Chat <test@example.com>",
      smtpUrl
    }
  }
})

const getJson = Effect.fnUntraced(function* <A>(
  url: string,
  headers: Record<string, string> = {}
) {
  const response = yield* Effect.tryPromise({
    try: () => fetch(url, { headers }),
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
  payload: unknown,
  headers: Record<string, string> = {}
) {
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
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

const patchJson = Effect.fnUntraced(function* <A>(
  url: string,
  payload: unknown,
  headers: Record<string, string> = {}
) {
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(url, {
        method: "PATCH",
        headers: { "content-type": "application/json", ...headers },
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

const smtpCapture = Effect.acquireRelease(
  Effect.tryPromise({
    try: async () => {
      const messages: Array<ParsedMail> = []
      const server = new SMTPServer({
        logger: false,
        authOptional: true,
        hideSTARTTLS: true,
        onData(stream, _session, callback) {
          simpleParser(stream).then(
            (message) => {
              messages.push(message)
              callback()
            },
            (error) => callback(error)
          )
        }
      })
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(0, "127.0.0.1", () => resolve())
      })
      const address = server.server.address()
      if (address === null || typeof address === "string") {
        throw new Error("Expected the SMTP capture server to have a port")
      }
      return { messages, port: address.port, server }
    },
    catch: (cause) => cause
  }),
  ({ server }) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
    )
)

layer(SharedSqlLive, { excludeTestServices: true })(
  "server end-to-end loop",
  (it) => {
    it.effect(
      "turns a @ds handoff into restrained thread details without exposing operations",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* resetTestDatabase
            evaluationInstructions.length = 0
            const sql = yield* SqlClient.SqlClient
            const context = yield* Layer.build(
              makeServerLayer(testConfig(), {
                sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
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

            const settings = yield* patchJson<ChannelSettings>(
              `${baseUrl}/api/channels/general/settings`,
              { presentation: { agentDetailVisibility: "thread" } }
            )
            assert.strictEqual(settings.status, 200)
            assert.strictEqual(
              settings.body.presentation.agentDetailVisibility,
              "thread"
            )

            const posted = yield* postJson<{
              readonly threadId: string
              readonly triggerId: string
            }>(`${baseUrl}/api/channels/general/messages`, {
              text: "@ds the deploy failed, please investigate"
            })
            assert.strictEqual(posted.status, 200)
            const threadId = posted.body.threadId

            const workspace = yield* Effect.gen(function* () {
              for (let attempt = 0; attempt < 400; attempt++) {
                const result = yield* getJson<WorkspaceDto>(
                  `${baseUrl}/api/workspace`
                )
                const thread = (result.body.threadsByChannel["1"] ?? []).find(
                  (candidate) => candidate.id === threadId
                )
                if (
                  thread?.agentDetails.some(
                    (detail) => detail.tone === "success"
                  )
                ) {
                  return result.body
                }
                yield* Effect.sleep("10 millis")
              }
              const final = yield* getJson<WorkspaceDto>(
                `${baseUrl}/api/workspace`
              )
              return final.body
            })

            const operationalSurface = workspace as unknown as Record<
              string,
              unknown
            >
            assert.strictEqual(operationalSurface.assignments, undefined)
            assert.strictEqual(operationalSurface.agentSessions, undefined)

            const thread = (workspace.threadsByChannel["1"] ?? []).find(
              (candidate) => candidate.id === threadId
            )
            assert.strictEqual(
              thread?.root.body,
              "@ds the deploy failed, please investigate"
            )
            assert.deepStrictEqual(
              [
                thread?.root.kind,
                ...(thread?.replies.map((item) => item.kind) ?? [])
              ],
              ["trigger", "outbox", "outbox"]
            )
            assert.deepStrictEqual(
              thread?.replies.map((item) => item.authorId),
              ["ds", "ds"]
            )
            assert.deepStrictEqual(
              thread?.replies.map((item) => item.body),
              [
                'I\'ll look into "Investigate the failed deploy" and report back here.',
                'Completed "Investigate the failed deploy"'
              ]
            )
            assert.deepStrictEqual(
              thread?.agentDetails.map((detail) => detail.label),
              ["DS finished work"]
            )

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

    it.effect("keeps thread agent details hidden by default", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* resetTestDatabase
          evaluationInstructions.length = 0
          const sql = yield* SqlClient.SqlClient
          const context = yield* Layer.build(
            makeServerLayer(testConfig(), {
              sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
              evaluatorLayer: acceptingEvaluator,
              workerLayer: localWorkerLayer()
            })
          )
          const server = Context.get(context, HttpServer.HttpServer)
          const baseUrl = `http://127.0.0.1:${serverPort(server)}`

          const posted = yield* postJson<{
            readonly threadId: string
            readonly triggerId: string
          }>(`${baseUrl}/api/channels/general/messages`, {
            text: "@ds the deploy failed, please investigate"
          })
          assert.strictEqual(posted.status, 200)

          for (let attempt = 0; attempt < 200; attempt++) {
            if (evaluationInstructions.length > 0) break
            yield* Effect.sleep("10 millis")
          }
          assert.strictEqual(evaluationInstructions.length, 1)

          const workspace = yield* getJson<WorkspaceDto>(
            `${baseUrl}/api/workspace`
          )
          const thread = (workspace.body.threadsByChannel["1"] ?? []).find(
            (candidate) => candidate.id === posted.body.threadId
          )
          assert.deepStrictEqual(thread?.agentDetails, [])
        })
      )
    )

    it.effect("does not evaluate plain messages without @ds", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* resetTestDatabase
          evaluationInstructions.length = 0
          const sql = yield* SqlClient.SqlClient
          const context = yield* Layer.build(
            makeServerLayer(testConfig(), {
              sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
              evaluatorLayer: acceptingEvaluator,
              workerLayer: localWorkerLayer()
            })
          )
          const server = Context.get(context, HttpServer.HttpServer)
          const baseUrl = `http://127.0.0.1:${serverPort(server)}`

          const posted = yield* postJson<{
            readonly threadId: string
            readonly triggerId: string
          }>(`${baseUrl}/api/channels/general/messages`, {
            text: "plain message without a handoff"
          })
          assert.strictEqual(posted.status, 200)
          yield* Effect.sleep("120 millis")

          const evalCount = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*)::int AS count FROM evals
          `
          assert.strictEqual(evalCount[0]?.count, 0)
          assert.deepStrictEqual(evaluationInstructions, [])
        })
      )
    )

    it.effect(
      "exposes defaults and persists channel-scoped router settings",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* resetTestDatabase
            const sql = yield* SqlClient.SqlClient
            const context = yield* Layer.build(
              makeServerLayer(testConfig(), {
                sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
                evaluatorLayer: acceptingEvaluator,
                workerLayer: localWorkerLayer()
              })
            )
            const server = Context.get(context, HttpServer.HttpServer)
            const baseUrl = `http://127.0.0.1:${serverPort(server)}`

            const initial = yield* getJson<ChannelSettings>(
              `${baseUrl}/api/channels/general/settings`
            )
            assert.strictEqual(initial.status, 200)
            assert.deepStrictEqual(initial.body, {
              router: { enabled: true, prompt: "" },
              presentation: { agentDetailVisibility: "hidden" }
            })

            const updated = yield* patchJson<ChannelSettings>(
              `${baseUrl}/api/channels/general/settings`,
              {
                router: {
                  enabled: false,
                  prompt: "Prefer concise operational summaries."
                },
                presentation: { agentDetailVisibility: "thread" }
              }
            )
            assert.strictEqual(updated.status, 200)
            assert.deepStrictEqual(updated.body, {
              router: {
                enabled: false,
                prompt: "Prefer concise operational summaries."
              },
              presentation: { agentDetailVisibility: "thread" }
            })

            const persisted = yield* getJson<ChannelSettings>(
              `${baseUrl}/api/channels/general/settings`
            )
            assert.deepStrictEqual(persisted.body, updated.body)

            const partial = yield* patchJson<ChannelSettings>(
              `${baseUrl}/api/channels/general/settings`,
              { router: { enabled: true } }
            )
            assert.strictEqual(partial.status, 200)
            assert.strictEqual(partial.body.router.enabled, true)
            assert.strictEqual(
              partial.body.router.prompt,
              "Prefer concise operational summaries."
            )
            assert.strictEqual(
              partial.body.presentation.agentDetailVisibility,
              "thread"
            )
          })
        )
    )

    it.effect("does not evaluate @ds when the channel router is disabled", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* resetTestDatabase
          evaluationInstructions.length = 0
          const sql = yield* SqlClient.SqlClient
          const context = yield* Layer.build(
            makeServerLayer(testConfig(), {
              sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
              evaluatorLayer: acceptingEvaluator,
              workerLayer: localWorkerLayer()
            })
          )
          const server = Context.get(context, HttpServer.HttpServer)
          const baseUrl = `http://127.0.0.1:${serverPort(server)}`

          const updated = yield* patchJson<ChannelSettings>(
            `${baseUrl}/api/channels/general/settings`,
            { router: { enabled: false } }
          )
          assert.strictEqual(updated.status, 200)
          const posted = yield* postJson<{
            readonly threadId: string
            readonly triggerId: string
          }>(`${baseUrl}/api/channels/general/messages`, {
            text: "@ds please investigate the failed deploy"
          })
          assert.strictEqual(posted.status, 200)
          let decisionKinds: ReadonlyArray<{ readonly kind: string }> = []
          for (let attempt = 0; attempt < 200; attempt++) {
            decisionKinds = yield* sql<{ readonly kind: string }>`
              SELECT kind FROM decisions ORDER BY id
            `
            if (decisionKinds.length > 0) break
            yield* Effect.sleep("10 millis")
          }
          assert.deepStrictEqual(decisionKinds, [{ kind: "ignore" }])
          const workCounts = yield* sql<{
            readonly tickets: number
            readonly assignments: number
          }>`
            SELECT
              (SELECT COUNT(*)::int FROM tickets) AS tickets,
              (SELECT COUNT(*)::int FROM assignments) AS assignments
          `
          assert.deepStrictEqual(workCounts[0], { tickets: 0, assignments: 0 })
          assert.deepStrictEqual(evaluationInstructions, [])
        })
      )
    )

    it.effect("passes the channel router prompt into evaluation", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* resetTestDatabase
          evaluationInstructions.length = 0
          const sql = yield* SqlClient.SqlClient
          const context = yield* Layer.build(
            makeServerLayer(testConfig(), {
              sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
              evaluatorLayer: acceptingEvaluator,
              workerLayer: localWorkerLayer()
            })
          )
          const server = Context.get(context, HttpServer.HttpServer)
          const baseUrl = `http://127.0.0.1:${serverPort(server)}`

          const updated = yield* patchJson<ChannelSettings>(
            `${baseUrl}/api/channels/general/settings`,
            {
              router: {
                prompt: "Prefer concise operational summaries."
              }
            }
          )
          assert.strictEqual(updated.status, 200)
          const posted = yield* postJson<{
            readonly threadId: string
            readonly triggerId: string
          }>(`${baseUrl}/api/channels/general/messages`, {
            text: "@ds please investigate the failed deploy"
          })
          assert.strictEqual(posted.status, 200)

          for (let attempt = 0; attempt < 200; attempt++) {
            if (evaluationInstructions.length > 0) break
            yield* Effect.sleep("10 millis")
          }
          assert.strictEqual(evaluationInstructions.length, 1)
          assert.match(
            evaluationInstructions[0] ?? "",
            /Prefer concise operational summaries\./
          )
        })
      )
    )

    it.effect("toggles reactions on user-facing conversation items", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* resetTestDatabase
          const sql = yield* SqlClient.SqlClient
          const context = yield* Layer.build(
            makeServerLayer(testConfig(), {
              sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
              evaluatorLayer: acceptingEvaluator,
              workerLayer: localWorkerLayer()
            })
          )
          const server = Context.get(context, HttpServer.HttpServer)
          const baseUrl = `http://127.0.0.1:${serverPort(server)}`

          const posted = yield* postJson<{
            readonly threadId: string
            readonly triggerId: string
          }>(`${baseUrl}/api/channels/general/messages`, {
            text: "plain message without a handoff"
          })
          assert.strictEqual(posted.status, 200)
          const itemId = `trigger-${posted.body.triggerId}`

          const added = yield* postJson<{
            readonly itemId: string
            readonly reactions: ReadonlyArray<{
              readonly emoji: string
              readonly count: number
              readonly active?: boolean
            }>
          }>(`${baseUrl}/api/conversation-items/${itemId}/reactions/toggle`, {
            emoji: "✅"
          })
          assert.strictEqual(added.status, 200)
          assert.deepStrictEqual(added.body.reactions, [
            { emoji: "✅", count: 1, active: true }
          ])

          const workspace = yield* getJson<WorkspaceDto>(
            `${baseUrl}/api/workspace`
          )
          const thread = (workspace.body.threadsByChannel["1"] ?? []).find(
            (candidate) => candidate.id === posted.body.threadId
          )
          assert.deepStrictEqual(thread?.root.reactions, [
            { emoji: "✅", count: 1, active: true }
          ])

          const removed = yield* postJson<{
            readonly itemId: string
            readonly reactions: ReadonlyArray<unknown>
          }>(`${baseUrl}/api/conversation-items/${itemId}/reactions/toggle`, {
            emoji: "✅"
          })
          assert.strictEqual(removed.status, 200)
          assert.deepStrictEqual(removed.body.reactions, [])
        })
      )
    )

    it.effect("returns a typed error for an unknown channel", () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* resetTestDatabase
          const sql = yield* SqlClient.SqlClient
          const context = yield* Layer.build(
            makeServerLayer(testConfig(), {
              sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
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
            "https://dstag.dev/problems/workspace-not-found"
          )
        })
      )
    )

    it.effect(
      "sends a magic-link email and uses its session for the workspace API",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* resetTestDatabase
            const sql = yield* SqlClient.SqlClient
            const pglite = yield* PgliteClient.PgliteClient
            const socket = yield* Effect.acquireRelease(
              Effect.tryPromise({
                try: async () => {
                  const socket = new PGLiteSocketServer({
                    db: pglite.pglite as PGlite,
                    host: "127.0.0.1",
                    port: 0,
                    maxConnections: 8
                  })
                  await socket.start()
                  return socket
                },
                catch: (cause) => cause
              }),
              (socket) => Effect.promise(() => socket.stop())
            )
            const smtp = yield* smtpCapture
            const [host, port] = socket.getServerConn().split(":")
            const context = yield* Layer.build(
              makeServerLayer(
                authTestConfig(
                  `postgres://postgres@${host}:${port}/postgres`,
                  `smtp://127.0.0.1:${smtp.port}`
                ),
                {
                  sqlLayer: Layer.succeed(SqlClient.SqlClient, sql),
                  evaluatorLayer: acceptingEvaluator,
                  workerLayer: localWorkerLayer()
                }
              )
            )
            const server = Context.get(context, HttpServer.HttpServer)
            const baseUrl = `http://127.0.0.1:${serverPort(server)}`

            const authStatus = yield* getJson<{ readonly enabled: boolean }>(
              `${baseUrl}/api/auth-status`
            )
            assert.strictEqual(authStatus.status, 200)
            assert.deepStrictEqual(authStatus.body, { enabled: true })

            const unauthenticated = yield* Effect.tryPromise({
              try: () => fetch(`${baseUrl}/api/workspace`),
              catch: (cause) => cause
            })
            assert.strictEqual(unauthenticated.status, 401)

            const signIn = yield* postJson<{ readonly status: boolean }>(
              `${baseUrl}/api/auth/sign-in/magic-link`,
              {
                email: "user@example.com",
                name: "Test User"
              }
            )
            assert.strictEqual(signIn.status, 200)
            assert.deepStrictEqual(signIn.body, { status: true })
            assert.strictEqual(smtp.messages.length, 1)

            const message = smtp.messages[0]
            assert.strictEqual(message.subject, "Sign in to DS Chat")
            const recipient = Array.isArray(message.to)
              ? message.to[0]?.value[0]?.address
              : message.to?.value[0]?.address
            assert.strictEqual(recipient, "user@example.com")
            const magicLink = message.text?.match(/https?:\/\/\S+/)?.[0]
            assert.notStrictEqual(magicLink, undefined)
            const token = new URL(magicLink!).searchParams.get("token")
            assert.notStrictEqual(token, null)

            const verifyResponse = yield* Effect.tryPromise({
              try: () =>
                fetch(
                  `${baseUrl}/api/auth/magic-link/verify?token=${encodeURIComponent(token!)}`
                ),
              catch: (cause) => cause
            })
            assert.strictEqual(verifyResponse.status, 200)
            const verifyBody = (yield* Effect.tryPromise({
              try: () => verifyResponse.json(),
              catch: (cause) => cause
            })) as {
              readonly user?: {
                readonly email?: string
                readonly name?: string
              }
              readonly session?: { readonly token?: string }
            }
            assert.strictEqual(verifyBody.user?.email, "user@example.com")
            assert.strictEqual(verifyBody.user?.name, "Test User")
            assert.notStrictEqual(verifyBody.session?.token, undefined)

            const setCookie = verifyResponse.headers.get("set-cookie")
            assert.notStrictEqual(setCookie, null)
            const sessionCookie = setCookie!.split(";")[0]!
            assert.match(sessionCookie, /^better-auth\.session_token=/)

            const workspace = yield* getJson<WorkspaceDto>(
              `${baseUrl}/api/workspace`,
              { cookie: sessionCookie }
            )
            assert.strictEqual(workspace.status, 200)
            assert.strictEqual(workspace.body.channels.length, 5)

            const registerOptions = yield* getJson<{
              readonly rp?: { readonly name?: string }
            }>(`${baseUrl}/api/auth/passkey/generate-register-options`, {
              cookie: sessionCookie
            })
            assert.strictEqual(registerOptions.status, 200)
            assert.strictEqual(registerOptions.body.rp?.name, "DS Chat")

            const passkeys = yield* getJson<ReadonlyArray<unknown>>(
              `${baseUrl}/api/auth/passkey/list-user-passkeys`,
              { cookie: sessionCookie }
            )
            assert.strictEqual(passkeys.status, 200)
            assert.deepStrictEqual(passkeys.body, [])

            const posted = yield* postJson<{
              readonly threadId: string
              readonly triggerId: string
            }>(
              `${baseUrl}/api/channels/general/messages`,
              { text: "authenticated workspace message" },
              { cookie: sessionCookie }
            )
            assert.strictEqual(posted.status, 200)

            const afterPost = yield* getJson<WorkspaceDto>(
              `${baseUrl}/api/workspace`,
              { cookie: sessionCookie }
            )
            const thread = (afterPost.body.threadsByChannel["1"] ?? []).find(
              (candidate) => candidate.id === posted.body.threadId
            )
            assert.strictEqual(thread?.root.authorId, "user@example.com")
          })
        )
    )
  }
)
