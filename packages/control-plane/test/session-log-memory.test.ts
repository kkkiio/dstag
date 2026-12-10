import { assert, describe, it } from "@effect/vitest"
import { PgClient } from "@effect/sql-pg"
import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
import { Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { readFileSync } from "node:fs"
import {
  SessionLogMemory,
  SessionLogMemoryError,
  type AppendSessionLogEntryInput
} from "../src/memory/SessionLogMemory.js"

const schemaSql = readFileSync(
  new URL("../migrations/schema.sql", import.meta.url),
  "utf8"
)

const runWithTestDatabase = <A, E>(
  effect: Effect.Effect<A, E, SessionLogMemory | SqlClient.SqlClient>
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
            maxConnections: 8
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
        maxConnections: 2
      })
      const TestLive = SessionLogMemory.layer.pipe(Layer.provideMerge(SqlLive))
      return yield* effect.pipe(Effect.provide(TestLive))
    })
  )

const seedSessions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`INSERT INTO channels (alias, name) VALUES ('general', 'General')`
  yield* sql`
    INSERT INTO agents (channel_id, alias, role)
    VALUES (1, 'router-main', 'router'), (1, 'worker-main', 'worker')
  `
  yield* sql`
    INSERT INTO agent_sessions (agent_id, channel_id, alias)
    VALUES (1, 1, 'router-session'), (2, 1, 'worker-session')
  `
})

const piMessageEntry = (
  sequence: number,
  entryId: string,
  content: string,
  entryAt: string
): AppendSessionLogEntryInput => ({
  sequence,
  entryId,
  parentEntryId: sequence === 1 ? null : `entry-${sequence - 1}`,
  entryType: "message",
  role: "user",
  content,
  rawData: {
    type: "message",
    id: entryId,
    parentId: sequence === 1 ? null : `entry-${sequence - 1}`,
    timestamp: entryAt,
    message: {
      role: "user",
      content: [{ type: "text", text: content }],
      timestamp: Date.parse(entryAt)
    }
  },
  entryAt
})

describe("SessionLogMemory", () => {
  it.live(
    "appends idempotently and supports list, search, and read memory operations",
    () =>
      runWithTestDatabase(
        Effect.gen(function* () {
          yield* seedSessions
          const memory = yield* SessionLogMemory
          const sql = yield* SqlClient.SqlClient
          const entries: ReadonlyArray<AppendSessionLogEntryInput> = [
            piMessageEntry(
              1,
              "entry-1",
              "hello router memory",
              "2026-01-01T00:00:00.000Z"
            ),
            {
              sequence: 2,
              entryId: "entry-2",
              parentEntryId: "entry-1",
              entryType: "custom",
              customType: "ds-tag.test.decision",
              content: "deploy investigation alpha",
              rawData: {
                type: "custom",
                id: "entry-2",
                parentId: "entry-1",
                timestamp: "2026-01-01T00:01:00.000Z",
                customType: "ds-tag.test.decision",
                data: { decision: "investigate" }
              },
              entryAt: "2026-01-01T00:01:00.000Z"
            },
            {
              sequence: 3,
              entryId: "entry-3",
              parentEntryId: "entry-2",
              entryType: "message",
              role: "toolResult",
              content: "truncated tool output beta",
              rawData: {
                type: "message",
                id: "entry-3",
                parentId: "entry-2",
                timestamp: "2026-01-01T00:02:00.000Z",
                message: {
                  role: "toolResult",
                  toolCallId: "call-1",
                  toolName: "read",
                  content: [
                    { type: "text", text: "truncated tool output beta" }
                  ],
                  isError: false,
                  timestamp: 1
                }
              },
              truncated: true,
              truncation: {
                policy: "toolResultTextMaxChars",
                maxChars: 28,
                originalChars: 100,
                retainedChars: 28
              },
              entryAt: "2026-01-01T00:02:00.000Z"
            }
          ]

          const appended = yield* memory.appendEntries({
            sessionId: "1",
            entries
          })
          assert.deepStrictEqual(appended.insertedEntryIds, [
            "entry-1",
            "entry-2",
            "entry-3"
          ])
          const repeated = yield* memory.appendEntries({
            sessionId: "1",
            entries
          })
          assert.strictEqual(repeated.insertedCount, 0)
          assert.strictEqual(repeated.existingCount, 3)
          const counts = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*)::int AS count FROM session_logs WHERE session_id = 1
        `
          assert.deepStrictEqual(counts, [{ count: 3 }])

          const firstPage = yield* memory.listSessions({
            role: "router",
            limit: 1
          })
          assert.strictEqual(firstPage.sessions.length, 1)
          assert.strictEqual(firstPage.sessions[0]?.sessionId, "1")
          assert.strictEqual(firstPage.sessions[0]?.entryCount, 3)
          assert.strictEqual(
            firstPage.sessions[0]?.latestPreview,
            "truncated tool output beta"
          )
          assert.strictEqual(
            firstPage.sessions[0]?.latestPreviewTruncated,
            true
          )
          assert.strictEqual(firstPage.nextCursor, null)
          assert.strictEqual(firstPage.limit, 1)

          const hits = yield* memory.searchLogs({
            query: "alpha",
            sessionId: "1",
            sequenceFrom: 1,
            sequenceTo: 3
          })
          assert.strictEqual(hits.entries.length, 1)
          assert.strictEqual(hits.entries[0]?.entryId, "entry-2")
          assert.strictEqual(hits.entries[0]?.entryType, "custom")
          assert.strictEqual(
            hits.entries[0]?.customType,
            "ds-tag.test.decision"
          )
          assert.ok(hits.entries[0] !== undefined && hits.entries[0].rank > 0)

          const window = yield* memory.readLogs({
            sessionId: "1",
            sequenceFrom: 2,
            sequenceTo: 3,
            limit: 1
          })
          assert.strictEqual(window.entries.length, 1)
          assert.strictEqual(window.entries[0]?.entryId, "entry-2")
          assert.strictEqual(window.hasMore, true)
          assert.strictEqual(window.limit, 1)
          assert.strictEqual(window.maxLimit, 200)
        })
      )
  )

  it.live("uses cursor pagination and rejects conflicting entry ids", () =>
    runWithTestDatabase(
      Effect.gen(function* () {
        yield* seedSessions
        const memory = yield* SessionLogMemory
        yield* memory.appendEntries({
          sessionId: "1",
          entries: [
            piMessageEntry(1, "entry-1", "first", "2026-01-01T00:00:00.000Z"),
            piMessageEntry(2, "entry-2", "second", "2026-01-01T00:01:00.000Z")
          ]
        })
        yield* memory.appendEntries({
          sessionId: "2",
          entries: [
            piMessageEntry(1, "entry-1", "worker", "2026-01-01T00:02:00.000Z")
          ]
        })

        const first = yield* memory.listSessions({ limit: 1 })
        assert.strictEqual(first.nextCursor !== null, true)
        const second = yield* memory.listSessions({
          limit: 1,
          cursor: first.nextCursor ?? undefined
        })
        assert.strictEqual(second.sessions.length, 1)
        assert.notStrictEqual(
          second.sessions[0]?.sessionId,
          first.sessions[0]?.sessionId
        )

        const conflict = yield* Effect.flip(
          memory.appendEntries({
            sessionId: "1",
            entries: [
              piMessageEntry(
                9,
                "entry-1",
                "changed",
                "2026-01-01T00:03:00.000Z"
              )
            ]
          })
        )
        assert.ok(conflict instanceof SessionLogMemoryError)
        assert.match(conflict.message, /different content/)
      })
    )
  )
})
