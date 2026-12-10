import { assert, describe, it } from "@effect/vitest"
import { schemaSqlPath } from "@dstag/control-plane"
import { PgClient } from "@effect/sql-pg"
import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
import { Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { readFileSync } from "node:fs"
import { detectAddressed, DschatSource } from "../src/DschatSource.js"
import { WorkspaceProjection } from "../src/WorkspaceProjection.js"

const schemaSql = readFileSync(schemaSqlPath, "utf8")

const runWithTestDatabase = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    DschatSource | WorkspaceProjection | SqlClient.SqlClient
  >
): Effect.Effect<A, E | SqlError.SqlError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.promise(() => PGlite.create()),
        (db) => Effect.promise(() => db.close())
      )
      yield* Effect.promise(() => db.exec(schemaSql))

      const server = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const server = new PGLiteSocketServer({
            db,
            host: "127.0.0.1",
            port: 0,
            maxConnections: 4
          })
          await server.start()
          return server
        }),
        (server) => Effect.promise(() => server.stop())
      )

      const [host, port] = server.getServerConn().split(":")
      const SqlLive = PgClient.layer({
        host,
        port: Number(port),
        database: "postgres",
        username: "postgres",
        maxConnections: 1
      })
      const TestLive = Layer.mergeAll(
        DschatSource.layer,
        WorkspaceProjection.layer
      ).pipe(Layer.provideMerge(SqlLive))

      return yield* effect.pipe(Effect.provide(TestLive))
    })
  )

describe("detectAddressed", () => {
  it.effect("matches supported mentions case-insensitively", () =>
    Effect.sync(() => {
      assert.strictEqual(detectAddressed("@ds please help"), "mention")
      assert.strictEqual(detectAddressed("ping @ROUTER now"), "mention")
      assert.strictEqual(detectAddressed("cc @devin"), "mention")
      assert.strictEqual(detectAddressed("no mention here"), null)
      assert.strictEqual(detectAddressed("email ds@example.com"), null)
      assert.strictEqual(detectAddressed("@dsmith is not a mention"), null)
    })
  )
})

describe("DschatSource + WorkspaceProjection", () => {
  it.live(
    "seeds default channels, ingests messages and replies, and projects the workspace",
    () =>
      runWithTestDatabase(
        Effect.gen(function* () {
          const dschat = yield* DschatSource
          const projection = yield* WorkspaceProjection
          const sql = yield* SqlClient.SqlClient

          yield* dschat.ensureDefaults()
          yield* dschat.ensureDefaults()

          const channelCount = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*)::int AS count FROM channels
          `
          assert.strictEqual(channelCount[0]?.count, 5)

          const first = yield* dschat.postChannelMessage({
            channelId: "general",
            text: "@ds investigate the failed deploy"
          })
          assert.match(first.threadId, /^[1-9]\d*$/)
          assert.match(first.triggerId, /^[1-9]\d*$/)

          const second = yield* dschat.postChannelMessage({
            channelId: "1",
            text: "a quieter note without a mention"
          })
          assert.notStrictEqual(second.threadId, first.threadId)

          const reply = yield* dschat.postThreadReply({
            threadId: first.threadId,
            text: "here is the deploy log excerpt"
          })
          assert.strictEqual(reply.threadId, first.threadId)

          const triggers = yield* sql<{
            readonly actor: string | null
            readonly addressed: string | null
          }>`
            SELECT actor, addressed FROM triggers ORDER BY id
          `
          assert.deepStrictEqual(triggers, [
            { actor: "you", addressed: "mention" },
            { actor: "you", addressed: null },
            { actor: "you", addressed: null }
          ])

          const workspace = yield* projection.workspace()

          assert.strictEqual(workspace.channels.length, 5)
          const general = workspace.channels[0]
          assert.strictEqual(general?.id, "1")
          assert.strictEqual(general?.name, "general")
          assert.strictEqual(
            general?.topic,
            "Team-wide coordination and agent supervision"
          )
          assert.strictEqual(general?.privacy, "public")
          assert.deepStrictEqual(general?.sourceLabels, ["dschat"])

          const threads = workspace.threadsByChannel["1"] ?? []
          assert.strictEqual(threads.length, 2)

          const firstThread = threads.find(
            (thread) => thread.id === first.threadId
          )
          assert.strictEqual(firstThread?.root.kind, "trigger")
          assert.strictEqual(
            firstThread?.root.body,
            "@ds investigate the failed deploy"
          )
          assert.strictEqual(firstThread?.root.authorId, "you")
          assert.strictEqual(firstThread?.replies.length, 1)
          assert.strictEqual(
            firstThread?.replies[0]?.body,
            "here is the deploy log excerpt"
          )
          assert.strictEqual(firstThread?.status, "active")

          const secondThread = threads.find(
            (thread) => thread.id === second.threadId
          )
          assert.strictEqual(
            secondThread?.root.body,
            "a quieter note without a mention"
          )
          assert.strictEqual(secondThread?.replies.length, 0)

          assert.deepStrictEqual(workspace.assignments, [])
          assert.deepStrictEqual(workspace.agentSessions, [])
        })
      )
  )

  it.live("returns a not-found error for missing channels and threads", () =>
    runWithTestDatabase(
      Effect.gen(function* () {
        const dschat = yield* DschatSource
        yield* dschat.ensureDefaults()

        const channelError = yield* dschat
          .postChannelMessage({ channelId: "nope", text: "hi" })
          .pipe(Effect.flip)
        assert.strictEqual(channelError._tag, "DschatNotFoundError")

        const threadError = yield* dschat
          .postThreadReply({ threadId: "999", text: "hi" })
          .pipe(Effect.flip)
        assert.strictEqual(threadError._tag, "DschatNotFoundError")
      })
    )
  )

  it.live("fans replies out as inputs to open subscribed tickets", () =>
    runWithTestDatabase(
      Effect.gen(function* () {
        const dschat = yield* DschatSource
        const sql = yield* SqlClient.SqlClient

        yield* dschat.ensureDefaults()
        const message = yield* dschat.postChannelMessage({
          channelId: "general",
          text: "@ds triage needed"
        })

        yield* sql`
            INSERT INTO agent_sessions (channel_id, alias, role)
            VALUES (1, 'router-general', 'router')
          `
        yield* sql`
            INSERT INTO evals (
              thread_id, router_session_id, primary_trigger_id,
              strength, status, policy_version
            ) VALUES (
              ${message.threadId}::bigint, 1, ${message.triggerId}::bigint,
              'explicit', 'decided', 'policy-v1'
            )
          `
        yield* sql`
            INSERT INTO decisions (
              eval_id, thread_id, kind, strength, policy_version, decided_at
            ) VALUES (1, ${message.threadId}::bigint, 'accept', 'explicit', 'policy-v1', NOW())
          `
        yield* sql`
            INSERT INTO mandates (decision_id, policy_version, strength, scope)
            VALUES (1, 'policy-v1', 'explicit', 'scope')
          `
        yield* sql`
            INSERT INTO tickets (
              channel_id, decision_id, mandate_id, origin_thread_id,
              origin_trigger_id, alias, title
            ) VALUES (
              1, 1, 1, ${message.threadId}::bigint,
              ${message.triggerId}::bigint, 'ticket-1', 'Triage'
            )
          `
        yield* sql`
            INSERT INTO thread_subscriptions (thread_id, ticket_id, is_context)
            VALUES (${message.threadId}::bigint, 1, FALSE)
          `

        yield* dschat.postThreadReply({
          threadId: message.threadId,
          text: "additional context for the worker"
        })

        const inputs = yield* sql<{
          readonly ticket_id: string
          readonly kind: string
          readonly trigger_id: string
          readonly is_human: boolean
        }>`
            SELECT ticket_id::text, kind, trigger_id::text, is_human
            FROM inputs
            ORDER BY id
          `
        assert.deepStrictEqual(inputs, [
          {
            ticket_id: "1",
            kind: "trigger",
            trigger_id: "2",
            is_human: true
          }
        ])
      })
    )
  )
})
