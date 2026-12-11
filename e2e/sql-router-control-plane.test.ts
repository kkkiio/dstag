import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import {
  RouterControlPlane,
  RouterEvaluator,
  RouterEvaluatorError,
  type EvaluateRouterThread,
  type RouterEvaluationSessionLog
} from "../packages/control-plane/src/domain/RouterControlPlane.js"
import { SqlRouterControlPlane } from "../packages/control-plane/src/persistence/SqlRouterControlPlane.js"

import { migratedPgliteLayer, resetSqlLayer } from "./pglite.js"
import { dstagSchemaSql } from "./schema.js"

const SharedSqlLive = migratedPgliteLayer(dstagSchemaSql)

const makeEvaluator = (
  responses: ReadonlyArray<{
    readonly responseText: string
    readonly sessionLogs?: ReadonlyArray<RouterEvaluationSessionLog>
  }>
) => {
  const calls: Array<EvaluateRouterThread> = []
  const layer = Layer.succeed(
    RouterEvaluator,
    RouterEvaluator.of({
      evaluate: (input) =>
        Effect.suspend(() => {
          calls.push(input)
          const response = responses[calls.length - 1]
          if (response === undefined) {
            return Effect.fail(
              new RouterEvaluatorError({
                operation: "fake.evaluate",
                message: "No fake router response configured"
              })
            )
          }
          const entryId = `runtime-event-${calls.length}`
          const entryAt = new Date().toISOString()
          return Effect.succeed({
            responseText: response.responseText,
            sessionLogs: response.sessionLogs ?? [
              {
                entryId,
                parentEntryId: null,
                entryType: "custom",
                customType: "dstag.runtime.message_end",
                role: "assistant",
                content: response.responseText,
                rawData: {
                  type: "custom",
                  id: entryId,
                  parentId: null,
                  timestamp: entryAt,
                  customType: "dstag.runtime.message_end",
                  data: {
                    eventType: "message_end",
                    messageRole: "assistant",
                    text: response.responseText
                  }
                },
                truncated: false,
                entryAt
              }
            ]
          })
        })
    })
  )
  return { calls, layer }
}

const runWithTestDatabase = <A, E>(
  evaluatorLayer: Layer.Layer<RouterEvaluator>,
  effect: Effect.Effect<A, E, RouterControlPlane | SqlClient.SqlClient>,
  options?: {
    readonly isolateThreadFailures?: boolean
  }
): Effect.Effect<A, E | SqlError.SqlError, SqlClient.SqlClient> => {
  const TestLive = SqlRouterControlPlane({
    policyVersion: "policy-v1",
    isolateThreadFailures: options?.isolateThreadFailures
  }).pipe(Layer.provideMerge(resetSqlLayer), Layer.provideMerge(evaluatorLayer))
  return effect.pipe(Effect.provide(TestLive))
}

const seedRouterChain = Effect.gen(function* () {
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
    INSERT INTO agent_sessions (channel_id, alias, role)
    VALUES (1, 'router-1', 'router')
  `
})

const insertTrigger = (input: {
  readonly alias: string
  readonly text: string
  readonly occurredAt: string
  readonly actor?: string
  readonly isHuman?: boolean
  readonly addressed?: "mention" | "direct"
  readonly threadId?: string
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly id: string }>`
      INSERT INTO triggers (
        source_id,
        alias,
        actor,
        is_human,
        addressed,
        occurred_at,
        content_snapshot
      ) VALUES (
        1,
        ${input.alias},
        ${input.actor ?? "U123"},
        ${input.isHuman ?? true},
        ${input.addressed ?? null},
        ${input.occurredAt},
        ${input.text}
      )
      RETURNING id::text AS id
    `
    const row = rows[0]
    if (row === undefined) {
      return yield* Effect.die(new Error("Trigger insert returned no id"))
    }
    yield* sql`
      INSERT INTO trigger_threads (trigger_id, thread_id, is_primary)
      VALUES (${row.id}::bigint, ${input.threadId ?? "1"}::bigint, TRUE)
    `
    return row.id
  })

const tableCounts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{
    readonly evals: number
    readonly eval_triggers: number
    readonly decisions: number
    readonly mandates: number
    readonly tickets: number
    readonly thread_subscriptions: number
    readonly inputs: number
    readonly assignments: number
    readonly session_logs: number
  }>`
    SELECT
      (SELECT COUNT(*)::int FROM evals) AS evals,
      (SELECT COUNT(*)::int FROM eval_triggers) AS eval_triggers,
      (SELECT COUNT(*)::int FROM decisions) AS decisions,
      (SELECT COUNT(*)::int FROM mandates) AS mandates,
      (SELECT COUNT(*)::int FROM tickets) AS tickets,
      (SELECT COUNT(*)::int FROM thread_subscriptions) AS thread_subscriptions,
      (SELECT COUNT(*)::int FROM inputs) AS inputs,
      (SELECT COUNT(*)::int FROM assignments) AS assignments,
      (SELECT COUNT(*)::int FROM session_logs) AS session_logs
  `
  return rows[0]
})

layer(SharedSqlLive, { excludeTestServices: true })(
  "SqlRouterControlPlane",
  (it) => {
    it.effect(
      "records an ignore decision without invoking the evaluator when the channel router is disabled",
      () => {
        const evaluator = makeEvaluator([])

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            const sql = yield* SqlClient.SqlClient
            yield* sql`
              UPDATE channels
              SET config = ${JSON.stringify({
                settings: { router: { enabled: false } }
              })}::jsonb
              WHERE id = 1
            `
            yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds please investigate",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const controlPlane = yield* RouterControlPlane

            const summary = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(summary.candidateThreads, 1)
            assert.strictEqual(summary.decidedThreads, 1)
            assert.strictEqual(summary.triggersEvaluated, 1)
            assert.strictEqual(summary.ticketsCreated, 0)
            assert.strictEqual(summary.outcomes[0]?.decisionKind, "ignore")
            assert.strictEqual(evaluator.calls.length, 0)

            const decisions = yield* sql<{
              readonly kind: string
              readonly reason: unknown
            }>`
              SELECT kind, reason FROM decisions ORDER BY id
            `
            assert.deepStrictEqual(decisions, [
              {
                kind: "ignore",
                reason: ["DS router is disabled for this channel"]
              }
            ])

            const second = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })
            assert.strictEqual(second.candidateThreads, 0)
          })
        )
      }
    )

    it.effect("persists an ignore decision and does not reprocess it", () => {
      const evaluator = makeEvaluator([
        {
          responseText: JSON.stringify({
            kind: "ignore",
            reason: ["No action is needed"]
          })
        }
      ])

      return runWithTestDatabase(
        evaluator.layer,
        Effect.gen(function* () {
          yield* seedRouterChain
          const triggerId = yield* insertTrigger({
            alias: "trigger-1",
            text: "@ds thanks for the update",
            occurredAt: "2024-01-01T00:00:00Z",
            addressed: "mention"
          })
          const controlPlane = yield* RouterControlPlane
          const sql = yield* SqlClient.SqlClient

          const summary = yield* controlPlane.processUnevaluated({
            channelId: "1",
            routerSessionId: "1"
          })

          assert.strictEqual(summary.candidateThreads, 1)
          assert.strictEqual(summary.decidedThreads, 1)
          assert.strictEqual(summary.triggersEvaluated, 1)
          assert.strictEqual(summary.ticketsCreated, 0)
          assert.strictEqual(summary.outcomes[0]?.decisionKind, "ignore")
          assert.strictEqual(evaluator.calls.length, 1)
          assert.deepStrictEqual(
            evaluator.calls[0]?.inputs.map((input) => [
              input.id,
              input.kind,
              input.text,
              input.threadId,
              input.sourceId,
              input.human
            ]),
            [
              [
                triggerId,
                "trigger",
                "@ds thanks for the update",
                "1",
                "1",
                true
              ]
            ]
          )
          assert.include(
            evaluator.calls[0]?.instruction,
            "Return exactly one JSON object"
          )

          const decisions = yield* sql<{
            readonly kind: string
            readonly strength: string
            readonly reason: ReadonlyArray<string>
            readonly policy_version: string
          }>`
          SELECT kind, strength, reason, policy_version
          FROM decisions
        `
          assert.deepStrictEqual(decisions, [
            {
              kind: "ignore",
              strength: "explicit",
              reason: ["No action is needed"],
              policy_version: "policy-v1"
            }
          ])

          const evals = yield* sql<{
            readonly status: string
            readonly actor: string | null
            readonly router_session_id: string
            readonly completed: boolean
          }>`
          SELECT
            status,
            actor,
            router_session_id::text,
            completed_at IS NOT NULL AS completed
          FROM evals
        `
          assert.deepStrictEqual(evals, [
            {
              status: "decided",
              actor: "U123",
              router_session_id: "1",
              completed: true
            }
          ])

          const counts = yield* tableCounts
          assert.deepStrictEqual(counts, {
            evals: 1,
            eval_triggers: 1,
            decisions: 1,
            mandates: 0,
            tickets: 0,
            thread_subscriptions: 0,
            inputs: 0,
            assignments: 0,
            session_logs: 2
          })

          const logs = yield* sql<{
            readonly sequence: number
            readonly entry_id: string
            readonly parent_entry_id: string | null
            readonly entry_type: string
            readonly custom_type: string | null
            readonly role: string | null
            readonly content: string | null
            readonly raw_data: Record<string, unknown>
          }>`
          SELECT
            sequence,
            entry_id,
            parent_entry_id,
            entry_type,
            custom_type,
            role,
            content,
            raw_data
          FROM session_logs
          WHERE session_id = 1
          ORDER BY sequence
        `
          assert.deepStrictEqual(
            logs.map((log) => [
              log.sequence,
              log.entry_type,
              log.custom_type,
              log.parent_entry_id
            ]),
            [
              [1, "custom", "dstag.runtime.message_end", null],
              [2, "custom", "dstag.router.decision", "runtime-event-1"]
            ]
          )
          assert.strictEqual(logs[0]?.role, "assistant")
          assert.strictEqual(
            logs[0]?.content,
            '{"kind":"ignore","reason":["No action is needed"]}'
          )
          const decisionRawData = logs[1]?.raw_data
          assert.strictEqual(decisionRawData?.type, "custom")
          assert.strictEqual(decisionRawData?.id, "router-decision-1")
          assert.strictEqual(decisionRawData?.parentId, "runtime-event-1")
          assert.deepStrictEqual(decisionRawData?.data, {
            eventType: "control_plane_decision",
            evalId: "1",
            decisionId: "1",
            threadId: "1",
            triggerIds: [triggerId],
            decisionKind: "ignore",
            ticketId: null
          })

          const second = yield* controlPlane.processUnevaluated({
            channelId: "1",
            routerSessionId: "1"
          })
          assert.strictEqual(second.candidateThreads, 0)
          assert.strictEqual(evaluator.calls.length, 1)
          assert.deepStrictEqual(yield* tableCounts, counts)
        })
      )
    })

    it.effect("persists an unavailable decision with inferred strength", () => {
      const evaluator = makeEvaluator([
        {
          responseText: JSON.stringify({
            kind: "unavailable",
            reason: ["The batch does not contain enough context"]
          })
        }
      ])

      return runWithTestDatabase(
        evaluator.layer,
        Effect.gen(function* () {
          yield* seedRouterChain
          yield* insertTrigger({
            alias: "trigger-1",
            text: "@ds what happened to the deployment?",
            occurredAt: "2024-01-01T00:00:00Z",
            addressed: "mention"
          })
          yield* insertTrigger({
            alias: "trigger-2",
            text: "deployment emitted an ambiguous webhook event",
            occurredAt: "2024-01-01T00:01:00Z",
            actor: "deploy-bot",
            isHuman: false
          })
          const controlPlane = yield* RouterControlPlane
          const sql = yield* SqlClient.SqlClient

          const summary = yield* controlPlane.processUnevaluated({
            channelId: "1",
            routerSessionId: "1"
          })

          assert.strictEqual(summary.decidedThreads, 1)
          assert.strictEqual(summary.outcomes[0]?.decisionKind, "unavailable")
          assert.strictEqual(evaluator.calls.length, 1)
          assert.deepStrictEqual(
            evaluator.calls[0]?.inputs.map((input) => [
              input.id,
              input.context ?? false
            ]),
            [
              ["1", false],
              ["2", true]
            ]
          )
          const decisions = yield* sql<{
            readonly kind: string
            readonly strength: string
            readonly reason: ReadonlyArray<string>
          }>`
          SELECT kind, strength, reason
          FROM decisions
        `
          assert.deepStrictEqual(decisions, [
            {
              kind: "unavailable",
              strength: "explicit",
              reason: ["The batch does not contain enough context"]
            }
          ])
          const counts = yield* tableCounts
          assert.strictEqual(counts?.evals, 1)
          assert.strictEqual(counts?.tickets, 0)
        })
      )
    })

    it.effect(
      "persists an accept decision as mandate, ticket, inputs, and subscription",
      () => {
        const evaluator = makeEvaluator([
          {
            responseText: JSON.stringify({
              kind: "accept",
              title: "Investigate failed deploy",
              scope: "Investigate the failed deploy and report the cause",
              summary: "Two deploy failure messages need triage",
              reason: ["The user directly asked for help"]
            })
          }
        ])

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            const firstTriggerId = yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds the deploy failed",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const secondTriggerId = yield* insertTrigger({
              alias: "trigger-2",
              text: "It fails at the migration step",
              occurredAt: "2024-01-01T00:01:00Z",
              actor: "U456",
              isHuman: true
            })
            const controlPlane = yield* RouterControlPlane
            const sql = yield* SqlClient.SqlClient

            const summary = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(summary.ticketsCreated, 1)
            assert.strictEqual(summary.assignmentsCreated, 1)
            assert.strictEqual(summary.failedThreads, 0)
            assert.strictEqual(summary.outcomes[0]?.decisionKind, "accept")
            assert.strictEqual(summary.outcomes[0]?.ticketId, "1")
            assert.strictEqual(summary.outcomes[0]?.assignmentId, "1")
            assert.deepStrictEqual(
              evaluator.calls[0]?.inputs.map((input) => input.id),
              [firstTriggerId, secondTriggerId]
            )
            assert.strictEqual(
              evaluator.calls[0]?.inputs[0]?.occurredAt,
              "2024-01-01T00:00:00.000Z"
            )

            const chain = yield* sql<{
              readonly decision_kind: string
              readonly mandate_scope: string
              readonly ticket_alias: string
              readonly ticket_title: string
              readonly ticket_status: string
              readonly origin_trigger_id: string
            }>`
          SELECT
            d.kind AS decision_kind,
            m.scope AS mandate_scope,
            t.alias AS ticket_alias,
            t.title AS ticket_title,
            t.status AS ticket_status,
            t.origin_trigger_id::text
          FROM decisions d
          JOIN mandates m ON m.decision_id = d.id
          JOIN tickets t ON t.mandate_id = m.id
        `
            assert.deepStrictEqual(chain, [
              {
                decision_kind: "accept",
                mandate_scope:
                  "Investigate the failed deploy and report the cause",
                ticket_alias: "ticket-decision-1",
                ticket_title: "Investigate failed deploy",
                ticket_status: "open",
                origin_trigger_id: firstTriggerId
              }
            ])

            const subscriptions = yield* sql<{
              readonly thread_id: string
              readonly ticket_id: string
              readonly is_context: boolean
            }>`
          SELECT thread_id::text, ticket_id::text, is_context
          FROM thread_subscriptions
        `
            assert.deepStrictEqual(subscriptions, [
              { thread_id: "1", ticket_id: "1", is_context: false }
            ])

            const assignments = yield* sql<{
              readonly ticket_id: string
              readonly alias: string
              readonly state: string
              readonly agent_session_id: string | null
            }>`
            SELECT ticket_id::text, alias, state, agent_session_id::text
            FROM assignments
          `
            assert.deepStrictEqual(assignments, [
              {
                ticket_id: "1",
                alias: "assignment-ticket-1",
                state: "pending",
                agent_session_id: null
              }
            ])

            const inputs = yield* sql<{
              readonly trigger_id: string
              readonly kind: string
              readonly is_human: boolean
              readonly payload: Record<string, unknown>
            }>`
          SELECT trigger_id::text, kind, is_human, payload
          FROM inputs
          ORDER BY id
        `
            assert.deepStrictEqual(
              inputs.map((input) => [
                input.trigger_id,
                input.kind,
                input.is_human,
                input.payload.decisionSummary,
                input.payload.mandateScope
              ]),
              [
                [
                  firstTriggerId,
                  "trigger",
                  true,
                  "Two deploy failure messages need triage",
                  "Investigate the failed deploy and report the cause"
                ],
                [
                  secondTriggerId,
                  "trigger",
                  true,
                  "Two deploy failure messages need triage",
                  "Investigate the failed deploy and report the cause"
                ]
              ]
            )

            const counts = yield* tableCounts
            assert.deepStrictEqual(counts, {
              evals: 1,
              eval_triggers: 2,
              decisions: 1,
              mandates: 1,
              tickets: 1,
              thread_subscriptions: 1,
              inputs: 2,
              assignments: 1,
              session_logs: 2
            })

            const second = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })
            assert.strictEqual(second.candidateThreads, 0)
            assert.strictEqual(evaluator.calls.length, 1)
            assert.deepStrictEqual(yield* tableCounts, counts)
          })
        )
      }
    )

    it.effect(
      "does not evaluate triggers already linked in eval_triggers",
      () => {
        const evaluator = makeEvaluator([])

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds already handled",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const sql = yield* SqlClient.SqlClient
            yield* sql`
          INSERT INTO evals (
            thread_id,
            router_session_id,
            primary_trigger_id,
            strength,
            actor,
            policy_version
          ) VALUES (
            1,
            1,
            1,
            'explicit',
            'U123',
            'policy-v1'
          )
        `
            yield* sql`
          INSERT INTO eval_triggers (eval_id, trigger_id)
          VALUES (1, 1)
        `

            const controlPlane = yield* RouterControlPlane
            const summary = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(summary.candidateThreads, 0)
            assert.strictEqual(evaluator.calls.length, 0)
            const counts = yield* tableCounts
            assert.strictEqual(counts?.evals, 1)
            assert.strictEqual(counts?.eval_triggers, 1)
            assert.strictEqual(counts?.decisions, 0)
          })
        )
      }
    )

    it.effect(
      "does not candidate threads that have only unaddressed triggers",
      () => {
        const evaluator = makeEvaluator([])

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            yield* insertTrigger({
              alias: "trigger-1",
              text: "background noise without a mention",
              occurredAt: "2024-01-01T00:00:00Z"
            })
            const controlPlane = yield* RouterControlPlane

            const summary = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(summary.candidateThreads, 0)
            assert.strictEqual(evaluator.calls.length, 0)
            assert.strictEqual((yield* tableCounts)?.evals, 0)
          })
        )
      }
    )

    it.effect(
      "isolates per-thread failures and continues with remaining candidates",
      () => {
        const evaluator = makeEvaluator([
          { responseText: "not json at all" },
          {
            responseText: JSON.stringify({
              kind: "accept",
              title: "Thread two follow-up",
              scope: "Follow up on thread two",
              summary: "Thread two needs a response"
            })
          }
        ])

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds first thread ask",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const sql = yield* SqlClient.SqlClient
            yield* sql`
            INSERT INTO threads (source_id, alias, external_key)
            VALUES (1, 'thread-2', 'C123:1700000000.000002')
          `
            yield* insertTrigger({
              alias: "trigger-2",
              text: "@ds second thread ask",
              occurredAt: "2024-01-01T00:01:00Z",
              addressed: "mention",
              threadId: "2"
            })
            const controlPlane = yield* RouterControlPlane

            const summary = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(summary.candidateThreads, 2)
            assert.strictEqual(summary.decidedThreads, 1)
            assert.strictEqual(summary.failedThreads, 1)
            assert.strictEqual(summary.ticketsCreated, 1)
            assert.deepStrictEqual(
              summary.outcomes.map((outcome) => [
                outcome.threadId,
                outcome.status
              ]),
              [
                ["1", "failed"],
                ["2", "decided"]
              ]
            )
            assert.strictEqual(evaluator.calls.length, 2)

            const counts = yield* tableCounts
            assert.strictEqual(counts?.evals, 1)
            assert.strictEqual(counts?.tickets, 1)
            assert.strictEqual(counts?.assignments, 1)
          }),
          { isolateThreadFailures: true }
        )
      }
    )

    it.effect("rejects a session whose role is not router", () => {
      const evaluator = makeEvaluator([])

      return runWithTestDatabase(
        evaluator.layer,
        Effect.gen(function* () {
          yield* seedRouterChain
          yield* insertTrigger({
            alias: "trigger-1",
            text: "@ds investigate",
            occurredAt: "2024-01-01T00:00:00Z",
            addressed: "mention"
          })
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE agent_sessions SET role = 'worker' WHERE id = 1`

          const controlPlane = yield* RouterControlPlane
          const error = yield* controlPlane
            .processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })
            .pipe(Effect.flip)

          assert.strictEqual(error._tag, "RouterControlPlaneError")
          if (error._tag === "RouterControlPlaneError") {
            assert.strictEqual(error.operation, "processThread")
            assert.include(error.message, "Router session 1 does not exist")
          }
          assert.strictEqual(evaluator.calls.length, 0)
          assert.strictEqual((yield* tableCounts)?.evals, 0)
        })
      )
    })

    it.effect(
      "fails malformed decisions without persisting partial eval state",
      () => {
        const evaluator = makeEvaluator([
          { responseText: "this is not decision json" }
        ])

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds investigate",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const controlPlane = yield* RouterControlPlane

            const error = yield* controlPlane
              .processUnevaluated({
                channelId: "1",
                routerSessionId: "1"
              })
              .pipe(Effect.flip)

            assert.strictEqual(error._tag, "RouterControlPlaneError")
            if (error._tag === "RouterControlPlaneError") {
              assert.strictEqual(error.operation, "decodeDecision")
              assert.include(error.message, "not valid decision JSON")
            }
            assert.strictEqual(evaluator.calls.length, 1)
            assert.deepStrictEqual(yield* tableCounts, {
              evals: 0,
              eval_triggers: 0,
              decisions: 0,
              mandates: 0,
              tickets: 0,
              thread_subscriptions: 0,
              inputs: 0,
              assignments: 0,
              session_logs: 0
            })
          })
        )
      }
    )

    it.effect(
      "rolls back the complete eval chain when a late persistence write fails",
      () => {
        const evaluator = makeEvaluator([
          {
            responseText: JSON.stringify({
              kind: "accept",
              title: "Investigate failed deploy",
              scope: "Investigate the failed deploy",
              summary: "Deploy failure needs triage"
            }),
            sessionLogs: [
              {
                entryId: "runtime-event-too-long",
                parentEntryId: null,
                entryType: "custom",
                customType: "x".repeat(256),
                role: "assistant",
                content: "too long for session_logs.custom_type",
                rawData: {
                  type: "custom",
                  id: "runtime-event-too-long",
                  parentId: null,
                  timestamp: "2024-01-01T00:00:00.000Z",
                  customType: "x".repeat(256),
                  data: { eventType: "message_end" }
                },
                entryAt: "2024-01-01T00:00:00.000Z"
              }
            ]
          }
        ])

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds investigate",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const controlPlane = yield* RouterControlPlane

            const error = yield* controlPlane
              .processUnevaluated({
                channelId: "1",
                routerSessionId: "1"
              })
              .pipe(Effect.flip)

            assert.strictEqual(error._tag, "RouterControlPlaneError")
            if (error._tag === "RouterControlPlaneError") {
              assert.strictEqual(error.operation, "processUnevaluated")
            }
            assert.deepStrictEqual(yield* tableCounts, {
              evals: 0,
              eval_triggers: 0,
              decisions: 0,
              mandates: 0,
              tickets: 0,
              thread_subscriptions: 0,
              inputs: 0,
              assignments: 0,
              session_logs: 0
            })
          })
        )
      }
    )
  }
)
