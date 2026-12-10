import { assert, describe, it } from "@effect/vitest"
import { AssignmentStore } from "@ds-tag/agents-scheduler"
import { PgClient } from "@effect/sql-pg"
import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
import { Effect, Layer, Schema } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { readFileSync } from "node:fs"
import {
  ChannelRow,
  DecisionRow,
  InputRow,
  SessionLogRow,
  TicketRow,
  TriggerRow,
  channelFromRow,
  decisionFromRow,
  inputFromRow,
  sessionLogFromRow,
  ticketFromRow,
  triggerFromRow
} from "../src/persistence/Rows.js"
import { SqlAssignmentStore } from "../src/persistence/SqlAssignmentStore.js"

const schemaSql = readFileSync(
  new URL("../migrations/schema.sql", import.meta.url),
  "utf8"
)

const runWithTestDatabase = <A, E>(
  effect: Effect.Effect<A, E, AssignmentStore | SqlClient.SqlClient>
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
      const TestLive = SqlAssignmentStore.pipe(Layer.provideMerge(SqlLive))

      return yield* effect.pipe(Effect.provide(TestLive))
    })
  )

const seedAssignmentChain = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    INSERT INTO channels (alias, name)
    VALUES ('general', 'General')
  `
  yield* sql`
    INSERT INTO sources (channel_id, alias, type, name, is_default)
    VALUES (1, 'slack-main', 'slack', 'Main Slack', TRUE)
  `
  yield* sql`
    INSERT INTO threads (source_id, alias, external_key)
    VALUES (1, 'thread-1', 'C123:1700000000.000001')
  `
  yield* sql`
    INSERT INTO triggers (
      source_id, alias, actor, is_human, addressed, occurred_at, content_snapshot
    ) VALUES (
      1, 'trigger-1', 'U123', TRUE, 'mention', NOW(), '@ds investigate this issue'
    )
  `
  yield* sql`
    INSERT INTO trigger_threads (trigger_id, thread_id, is_primary)
    VALUES (1, 1, TRUE)
  `
  yield* sql`
    INSERT INTO agent_sessions (channel_id, alias, role)
    VALUES (1, 'router-1', 'router')
  `
  yield* sql`
    INSERT INTO evals (
      thread_id, router_session_id, primary_trigger_id, strength, actor, policy_version
    ) VALUES (
      1, 1, 1, 'explicit', 'U123', 'policy-v1'
    )
  `
  yield* sql`
    INSERT INTO eval_triggers (eval_id, trigger_id)
    VALUES (1, 1)
  `
  yield* sql`
    INSERT INTO decisions (eval_id, thread_id, kind, strength, policy_version)
    VALUES (1, 1, 'accept', 'explicit', 'policy-v1')
  `
  yield* sql`
    INSERT INTO mandates (decision_id, policy_version, strength, scope, actor)
    VALUES (1, 'policy-v1', 'explicit', 'Investigate the issue', 'U123')
  `
  yield* sql`
    INSERT INTO tickets (
      channel_id, decision_id, mandate_id, origin_thread_id, origin_trigger_id, alias, title
    ) VALUES (
      1, 1, 1, 1, 1, 'ticket-1', 'Investigate the issue'
    )
  `
  yield* sql`
    INSERT INTO thread_subscriptions (thread_id, ticket_id)
    VALUES (1, 1)
  `
  yield* sql`
    INSERT INTO assignments (ticket_id, alias)
    VALUES (1, 'assignment-1')
  `
  yield* sql`
    INSERT INTO inputs (ticket_id, kind, trigger_id, is_human)
    VALUES (1, 'trigger', 1, TRUE)
  `
  yield* sql`
    INSERT INTO inputs (ticket_id, kind, note, is_human)
    VALUES (1, 'text', 'Additional context', TRUE)
  `
})

describe("SqlAssignmentStore", () => {
  it.live("decodes core database rows into runtime models", () =>
    runWithTestDatabase(
      Effect.gen(function* () {
        yield* seedAssignmentChain
        const sql = yield* SqlClient.SqlClient

        yield* sql`
          INSERT INTO session_logs (
            session_id, sequence, entry_id, entry_type, custom_type, content, raw_data
          ) VALUES (
            1, 1, 'entry-1', 'custom', 'ds-tag.test.note', 'Router session created', '{"source":"test"}'::jsonb
          )
        `

        const channelRows = yield* sql`SELECT * FROM channels WHERE id = 1`
        const channel = channelFromRow(
          yield* Schema.decodeUnknownEffect(ChannelRow)(channelRows[0])
        )
        assert.strictEqual(channel.id, "1")
        assert.strictEqual(channel.alias, "general")

        const triggerRows = yield* sql`SELECT * FROM triggers WHERE id = 1`
        const trigger = triggerFromRow(
          yield* Schema.decodeUnknownEffect(TriggerRow)(triggerRows[0])
        )
        assert.strictEqual(
          trigger.contentSnapshot,
          "@ds investigate this issue"
        )
        assert.strictEqual(trigger.addressed, "mention")

        const decisionRows = yield* sql`SELECT * FROM decisions WHERE id = 1`
        const decision = decisionFromRow(
          yield* Schema.decodeUnknownEffect(DecisionRow)(decisionRows[0])
        )
        assert.strictEqual(decision.kind, "accept")
        assert.deepStrictEqual(decision.reason, [])

        const ticketRows = yield* sql`SELECT * FROM tickets WHERE id = 1`
        const ticket = ticketFromRow(
          yield* Schema.decodeUnknownEffect(TicketRow)(ticketRows[0])
        )
        assert.strictEqual(ticket.mandateId, "1")
        assert.strictEqual(ticket.status, "open")

        const inputRows = yield* sql`SELECT * FROM inputs WHERE id = 1`
        const ticketInput = inputFromRow(
          yield* Schema.decodeUnknownEffect(InputRow)(inputRows[0])
        )
        assert.strictEqual(ticketInput.triggerId, "1")
        assert.strictEqual(ticketInput.deliveredAt, null)

        const logRows = yield* sql`SELECT * FROM session_logs WHERE id = 1`
        const log = sessionLogFromRow(
          yield* Schema.decodeUnknownEffect(SessionLogRow)(logRows[0])
        )
        assert.strictEqual(log.sessionId, "1")
        assert.deepStrictEqual(log.rawData, { source: "test" })
      })
    )
  )

  it.live(
    "projects active assignments and marks initial inputs delivered",
    () =>
      runWithTestDatabase(
        Effect.gen(function* () {
          yield* seedAssignmentChain
          const store = yield* AssignmentStore
          const sql = yield* SqlClient.SqlClient

          const initial = yield* store.listActive()
          assert.strictEqual(initial.length, 1)
          assert.strictEqual(initial[0]?.assignmentId, "1")
          assert.strictEqual(initial[0]?.ticketId, "1")
          assert.strictEqual(initial[0]?.title, "Investigate the issue")
          assert.strictEqual(initial[0]?.mandateScope, "Investigate the issue")
          assert.strictEqual(initial[0]?.state, "pending")
          assert.strictEqual(initial[0]?.worker, undefined)
          assert.deepStrictEqual(
            initial[0]?.inputs.map((input) => [
              input.id,
              input.kind,
              input.text
            ]),
            [
              ["1", "trigger", "@ds investigate this issue"],
              ["2", "text", "Additional context"]
            ]
          )

          yield* store.markStarted({
            assignmentId: "1",
            binding: { type: "devin", id: "devin-session-1" },
            inputIds: ["1"]
          })

          const active = yield* store.listActive()
          assert.strictEqual(active.length, 1)
          assert.strictEqual(active[0]?.state, "running")
          assert.deepStrictEqual(active[0]?.worker, {
            type: "devin",
            id: "devin-session-1"
          })
          assert.deepStrictEqual(
            active[0]?.inputs.map((input) => input.id),
            ["2"]
          )

          const assignments = yield* sql<{
            readonly state: string
            readonly agent_session_id: string | null
            readonly started: boolean
            readonly delivered: boolean
          }>`
        SELECT
          state,
          agent_session_id::text,
          started_at IS NOT NULL AS started,
          delivered_at IS NOT NULL AS delivered
        FROM assignments
        WHERE id = 1
      `
          assert.deepStrictEqual(assignments, [
            {
              state: "running",
              agent_session_id: "2",
              started: true,
              delivered: true
            }
          ])

          const sessions = yield* sql<{
            readonly parent_session_id: string | null
            readonly status: string
            readonly worker_type: string
            readonly worker_id: string
          }>`
        SELECT
          parent_session_id::text,
          status,
          state_snapshot -> 'worker' ->> 'type' AS worker_type,
          state_snapshot -> 'worker' ->> 'id' AS worker_id
        FROM agent_sessions
        WHERE id = 2
      `
          assert.deepStrictEqual(sessions, [
            {
              parent_session_id: "1",
              status: "running",
              worker_type: "devin",
              worker_id: "devin-session-1"
            }
          ])

          const inputs = yield* sql<{
            readonly id: string
            readonly delivered_to: string | null
            readonly delivered: boolean
          }>`
        SELECT
          id::text,
          delivered_to_assignment_id::text AS delivered_to,
          delivered_at IS NOT NULL AS delivered
        FROM inputs
        ORDER BY id
      `
          assert.deepStrictEqual(inputs, [
            { id: "1", delivered_to: "1", delivered: true },
            { id: "2", delivered_to: null, delivered: false }
          ])
        })
      )
  )

  it.live(
    "delivers incremental inputs and records observations without touching ticket outcome",
    () =>
      runWithTestDatabase(
        Effect.gen(function* () {
          yield* seedAssignmentChain
          const store = yield* AssignmentStore
          const sql = yield* SqlClient.SqlClient

          yield* store.markStarted({
            assignmentId: "1",
            binding: { type: "devin", id: "devin-session-1" },
            inputIds: ["1"]
          })
          yield* store.markInputsDelivered({
            assignmentId: "1",
            inputIds: ["2"]
          })

          yield* store.recordObservation({
            assignmentId: "1",
            observation: {
              status: "waiting",
              report: {
                state: "progress",
                summary: "Investigation underway",
                question: null
              },
              messages: [
                {
                  eventId: "event-1",
                  source: "worker",
                  text: "I am reading the failing logs",
                  createdAt: 1700000001,
                  raw: { nested: true }
                }
              ],
              cursor: "cursor-1",
              raw: { providerStatus: "working" }
            }
          })

          const active = yield* store.listActive()
          assert.strictEqual(active.length, 1)
          assert.strictEqual(active[0]?.cursor, "cursor-1")
          assert.deepStrictEqual(active[0]?.inputs, [])

          const assignments = yield* sql<{
            readonly state: string
            readonly report_state: string | null
            readonly report_summary: string | null
            readonly reported: boolean
            readonly idle: boolean
            readonly ended: boolean
          }>`
        SELECT
          state,
          report_state,
          report_summary,
          reported_at IS NOT NULL AS reported,
          idle_at IS NOT NULL AS idle,
          ended_at IS NOT NULL AS ended
        FROM assignments
        WHERE id = 1
      `
          assert.deepStrictEqual(assignments, [
            {
              state: "running",
              report_state: "progress",
              report_summary: "Investigation underway",
              reported: true,
              idle: true,
              ended: false
            }
          ])

          const sessions = yield* sql<{
            readonly status: string
            readonly summary: string | null
            readonly cursor: string | null
            readonly worker_status: string | null
          }>`
        SELECT
          status,
          summary,
          state_snapshot ->> 'cursor' AS cursor,
          state_snapshot ->> 'workerStatus' AS worker_status
        FROM agent_sessions
        WHERE id = 2
      `
          assert.deepStrictEqual(sessions, [
            {
              status: "waiting",
              summary: "Investigation underway",
              cursor: "cursor-1",
              worker_status: "waiting"
            }
          ])

          const logs = yield* sql<{
            readonly sequence: number
            readonly entry_type: string
            readonly custom_type: string | null
            readonly role: string | null
            readonly content: string | null
            readonly raw_data: Record<string, unknown>
          }>`
        SELECT sequence, entry_type, custom_type, role, content, raw_data
        FROM session_logs
        WHERE session_id = 2
        ORDER BY sequence
      `
          assert.strictEqual(logs.length, 2)
          assert.strictEqual(logs[0]?.sequence, 1)
          assert.strictEqual(logs[0]?.entry_type, "message")
          assert.strictEqual(logs[0]?.role, "assistant")
          assert.strictEqual(logs[0]?.custom_type, null)
          assert.strictEqual(logs[0]?.content, "I am reading the failing logs")
          assert.deepStrictEqual(logs[0]?.raw_data.metadata, {
            eventId: "event-1",
            source: "worker",
            createdAt: 1700000001
          })
          assert.strictEqual(logs[1]?.sequence, 2)
          assert.strictEqual(logs[1]?.entry_type, "custom")
          assert.strictEqual(logs[1]?.custom_type, "ds-tag.worker.status")
          assert.strictEqual(logs[1]?.content, "Worker waiting")

          const tickets = yield* sql<{
            readonly status: string
            readonly outcome: string | null
          }>`
        SELECT status, outcome
        FROM tickets
        WHERE id = 1
      `
          assert.deepStrictEqual(tickets, [{ status: "open", outcome: null }])

          yield* store.recordObservation({
            assignmentId: "1",
            observation: {
              status: "waiting",
              messages: [],
              cursor: "cursor-1"
            }
          })
          const logCountAfterRepeatedStatus = yield* sql<{
            readonly count: number
          }>`
        SELECT COUNT(*)::int AS count
        FROM session_logs
        WHERE session_id = 2
      `
          assert.strictEqual(logCountAfterRepeatedStatus[0]?.count, 2)

          yield* store.recordObservation({
            assignmentId: "1",
            observation: {
              status: "finished",
              report: { state: "ready", summary: "Ready for review" },
              messages: [],
              cursor: "cursor-2"
            }
          })

          assert.deepStrictEqual(yield* store.listActive(), [])
          const ended = yield* sql<{
            readonly state: string
            readonly ended_reason: string | null
            readonly report_state: string | null
          }>`
        SELECT state, ended_reason, report_state
        FROM assignments
        WHERE id = 1
      `
          assert.deepStrictEqual(ended, [
            {
              state: "ended",
              ended_reason: "worker_finished",
              report_state: "ready"
            }
          ])
        })
      )
  )

  it.live(
    "records worker failures while preserving assignment activation state",
    () =>
      runWithTestDatabase(
        Effect.gen(function* () {
          yield* seedAssignmentChain
          const store = yield* AssignmentStore
          const sql = yield* SqlClient.SqlClient

          yield* store.recordWorkerFailure({
            assignmentId: "1",
            operation: "start",
            message: "devin unavailable"
          })

          const pending = yield* store.listActive()
          assert.strictEqual(pending[0]?.state, "pending")
          const failedBeforeStart = yield* sql<{
            readonly delivery_error: string | null
            readonly failed: boolean
          }>`
        SELECT delivery_error, delivery_failed_at IS NOT NULL AS failed
        FROM assignments
        WHERE id = 1
      `
          assert.deepStrictEqual(failedBeforeStart, [
            {
              delivery_error: "start: devin unavailable",
              failed: true
            }
          ])

          yield* store.markStarted({
            assignmentId: "1",
            binding: { type: "devin", id: "devin-session-1" },
            inputIds: ["1"]
          })
          yield* store.recordWorkerFailure({
            assignmentId: "1",
            operation: "observe",
            message: "observe timed out"
          })

          const running = yield* store.listActive()
          assert.strictEqual(running[0]?.state, "running")
          const logs = yield* sql<{
            readonly entry_type: string
            readonly custom_type: string | null
            readonly content: string | null
            readonly raw_data: Record<string, unknown>
          }>`
        SELECT entry_type, custom_type, content, raw_data
        FROM session_logs
        WHERE session_id = 2
        ORDER BY sequence
      `
          assert.deepStrictEqual(
            logs.map((log) => [
              log.entry_type,
              log.custom_type,
              log.content,
              log.raw_data.data
            ]),
            [
              [
                "custom",
                "ds-tag.worker.failure",
                "observe: observe timed out",
                {
                  operation: "observe",
                  message: "observe timed out"
                }
              ]
            ]
          )
        })
      )
  )
})
