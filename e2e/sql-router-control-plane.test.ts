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
import {
  RouterOrchestration,
  type RouterRouteInput
} from "../packages/control-plane/src/domain/RouterOrchestration.js"
import { SqlRouterControlPlane } from "../packages/control-plane/src/persistence/SqlRouterControlPlane.js"
import { SqlRouterOrchestration } from "../packages/control-plane/src/persistence/SqlRouterOrchestration.js"

import { migratedPgliteLayer, resetSqlLayer } from "./pglite.js"
import { dstagSchemaSql } from "./schema.js"

const SharedSqlLive = migratedPgliteLayer(dstagSchemaSql)

interface EvaluatorOrchestration {
  route(input: RouterRouteInput): Effect.Effect<unknown, unknown>
}

type EvaluatorBehavior = (
  input: EvaluateRouterThread,
  orchestration: EvaluatorOrchestration
) => Effect.Effect<unknown, unknown>

const makeEvaluator = (behavior?: EvaluatorBehavior) => {
  const calls: Array<EvaluateRouterThread> = []
  const layer = Layer.effect(
    RouterEvaluator,
    Effect.gen(function* () {
      const orchestration = yield* RouterOrchestration
      return RouterEvaluator.of({
        evaluate: (input) =>
          Effect.gen(function* () {
            calls.push(input)
            if (behavior !== undefined) {
              yield* behavior(input, orchestration).pipe(
                Effect.mapError(
                  (cause) =>
                    new RouterEvaluatorError({
                      operation: "fake.evaluate",
                      message:
                        cause instanceof Error ? cause.message : String(cause),
                      cause
                    })
                )
              )
            }
            const entryAt = new Date().toISOString()
            return {
              responseText: "router report",
              sessionLogs: [
                {
                  entryId: `runtime-event-${calls.length}`,
                  parentEntryId: null,
                  entryType: "message",
                  role: "assistant",
                  content: "router report",
                  rawData: {
                    type: "message",
                    id: `runtime-event-${calls.length}`,
                    timestamp: entryAt,
                    role: "assistant",
                    content: "router report"
                  },
                  truncated: false,
                  entryAt
                }
              ] satisfies ReadonlyArray<RouterEvaluationSessionLog>
            }
          })
      })
    })
  )
  return { calls, layer }
}

const runWithTestDatabase = <A, E>(
  evaluatorLayer: Layer.Layer<RouterEvaluator, never, RouterOrchestration>,
  effect: Effect.Effect<A, E, RouterControlPlane | SqlClient.SqlClient>,
  options?: {
    readonly isolateThreadFailures?: boolean
  }
): Effect.Effect<A, E | SqlError.SqlError, SqlClient.SqlClient> => {
  const OrchestrationLive = SqlRouterOrchestration.pipe(
    Layer.provideMerge(resetSqlLayer)
  )
  const EvaluatorLive = evaluatorLayer.pipe(
    Layer.provideMerge(OrchestrationLive)
  )
  const TestLive = SqlRouterControlPlane({
    policyVersion: "policy-v1",
    isolateThreadFailures: options?.isolateThreadFailures
  }).pipe(Layer.provideMerge(resetSqlLayer), Layer.provideMerge(EvaluatorLive))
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

const insertThread = (alias: string, externalKey: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly id: string }>`
      INSERT INTO threads (source_id, alias, external_key)
      VALUES (1, ${alias}, ${externalKey})
      RETURNING id::text AS id
    `
    return rows[0]!.id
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

const acceptBehavior: EvaluatorBehavior = (input, orchestration) =>
  orchestration.route({
    channelId: input.channelId,
    routerSessionId: input.routerSessionId,
    decisions: [
      {
        trigger_id: input.primaryTriggerId,
        kind: "accept",
        title: "Investigate failed deploy",
        worktree_name: "investigate-deploy",
        acknowledgement: "我会调查部署失败的原因。",
        note: "routing note"
      }
    ]
  })

layer(SharedSqlLive, { excludeTestServices: true })(
  "SqlRouterControlPlane",
  (it) => {
    it.effect(
      "records an ignore decision without invoking the evaluator when the channel router is disabled",
      () => {
        const evaluator = makeEvaluator()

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
            assert.strictEqual(summary.outcomes[0]?.decisionKind, "ignore")
            assert.strictEqual(evaluator.calls.length, 0)

            const second = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })
            assert.strictEqual(second.candidateThreads, 0)
          })
        )
      }
    )

    it.effect("records an ignore decision through orchestrator_route", () => {
      const evaluator = makeEvaluator((input, orchestration) =>
        orchestration.route({
          channelId: input.channelId,
          routerSessionId: input.routerSessionId,
          decisions: [
            {
              trigger_id: input.primaryTriggerId,
              kind: "ignore",
              reason: "No action is needed"
            }
          ]
        })
      )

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
          assert.strictEqual(summary.outcomes[0]?.decisionKind, "ignore")
          assert.strictEqual(summary.outcomes[0]?.fallback, false)
          assert.strictEqual(evaluator.calls.length, 1)
          assert.strictEqual(evaluator.calls[0]?.evalId, "1")
          assert.strictEqual(evaluator.calls[0]?.primaryTriggerId, triggerId)
          assert.strictEqual(evaluator.calls[0]?.strength, "explicit")
          assert.include(
            evaluator.calls[0]?.instruction,
            "control-plane operations"
          )

          const decisions = yield* sql<{
            readonly kind: string
            readonly strength: string
            readonly reason: unknown
          }>`
            SELECT kind, strength, reason FROM decisions
          `
          assert.deepStrictEqual(decisions, [
            {
              kind: "ignore",
              strength: "explicit",
              reason: "No action is needed"
            }
          ])

          const evals = yield* sql<{
            readonly status: string
            readonly actor: string | null
            readonly completed: boolean
          }>`
            SELECT status, actor, completed_at IS NOT NULL AS completed
            FROM evals
          `
          assert.deepStrictEqual(evals, [
            { status: "decided", actor: "U123", completed: true }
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
            session_logs: 1
          })

          const second = yield* controlPlane.processUnevaluated({
            channelId: "1",
            routerSessionId: "1"
          })
          assert.strictEqual(second.candidateThreads, 0)
          assert.strictEqual(evaluator.calls.length, 1)
        })
      )
    })

    it.effect(
      "accepts through orchestrator_route and fans later thread messages out by subscription",
      () => {
        const evaluator = makeEvaluator(acceptBehavior)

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
            assert.strictEqual(summary.outcomes[0]?.decisionKind, "accept")
            assert.strictEqual(summary.outcomes[0]?.ticketId, "1")
            assert.strictEqual(summary.outcomes[0]?.assignmentId, "1")
            assert.deepStrictEqual(
              evaluator.calls[0]?.inputs.map((input) => input.id),
              [firstTriggerId, secondTriggerId]
            )

            const chain = yield* sql<{
              readonly decision_kind: string
              readonly mandate_scope: string
              readonly ticket_title: string
              readonly origin_trigger_id: string
            }>`
              SELECT
                d.kind AS decision_kind,
                m.scope AS mandate_scope,
                t.title AS ticket_title,
                t.origin_trigger_id::text
              FROM decisions d
              JOIN mandates m ON m.decision_id = d.id
              JOIN tickets t ON t.mandate_id = m.id
            `
            assert.deepStrictEqual(chain, [
              {
                decision_kind: "accept",
                mandate_scope: "Investigate failed deploy",
                ticket_title: "Investigate failed deploy",
                origin_trigger_id: firstTriggerId
              }
            ])

            const acknowledgements = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*)::int AS count
              FROM outbox_messages
              WHERE kind = 'acknowledgement'
            `
            assert.strictEqual(acknowledgements[0]?.count, 1)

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
              session_logs: 1
            })

            const followupId = yield* insertTrigger({
              alias: "trigger-3",
              text: "The failing migration is 002_auth.sql",
              occurredAt: "2024-01-01T00:02:00Z",
              actor: "U456",
              isHuman: true
            })
            const second = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(second.candidateThreads, 0)
            assert.strictEqual(second.subscriptionInputsCreated, 1)
            assert.strictEqual(evaluator.calls.length, 1)
            const fanout = yield* sql<{
              readonly trigger_id: string
              readonly payload: Record<string, unknown>
            }>`
              SELECT trigger_id::text, payload
              FROM inputs
              WHERE trigger_id = ${followupId}::bigint
            `
            assert.strictEqual(fanout.length, 1)
            assert.strictEqual(fanout[0]?.payload.subscriptionFanout, true)
          })
        )
      }
    )

    it.effect(
      "attaches a later explicit trigger to an existing ticket and subscribes its thread",
      () => {
        const evaluator = makeEvaluator((input, orchestration) =>
          orchestration.route({
            channelId: input.channelId,
            routerSessionId: input.routerSessionId,
            decisions: [
              input.threadId === "1"
                ? {
                    trigger_id: input.primaryTriggerId,
                    kind: "accept",
                    title: "Investigate failed deploy",
                    worktree_name: "investigate-deploy",
                    acknowledgement: "我会调查部署失败的原因。"
                  }
                : {
                    trigger_id: input.primaryTriggerId,
                    kind: "attach",
                    ticket_id: "1",
                    note: "same deployment failure"
                  }
            ]
          })
        )

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds the deploy failed",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const controlPlane = yield* RouterControlPlane
            yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            const thread2 = yield* insertThread(
              "thread-2",
              "C123:1700000000.000002"
            )
            yield* insertTrigger({
              alias: "trigger-2",
              text: "@ds this webhook is the same deploy failure",
              occurredAt: "2024-01-01T00:03:00Z",
              addressed: "mention",
              threadId: thread2
            })
            const second = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(second.decidedThreads, 1)
            assert.strictEqual(second.outcomes[0]?.decisionKind, "attach")
            const subscriptions = yield* (yield* SqlClient.SqlClient)<{
              readonly thread_id: string
              readonly ticket_id: string
            }>`
              SELECT thread_id::text, ticket_id::text
              FROM thread_subscriptions
              WHERE dropped_at IS NULL
              ORDER BY thread_id
            `
            assert.deepStrictEqual(subscriptions, [
              { thread_id: "1", ticket_id: "1" },
              { thread_id: thread2, ticket_id: "1" }
            ])
            const counts = yield* tableCounts
            assert.strictEqual(counts?.tickets, 1)
            assert.strictEqual(counts?.inputs, 2)
          })
        )
      }
    )

    it.effect(
      "records fallback unavailable when the run ends without an operation decision",
      () => {
        const evaluator = makeEvaluator()

        return runWithTestDatabase(
          evaluator.layer,
          Effect.gen(function* () {
            yield* seedRouterChain
            yield* insertTrigger({
              alias: "trigger-1",
              text: "@ds what happened?",
              occurredAt: "2024-01-01T00:00:00Z",
              addressed: "mention"
            })
            const controlPlane = yield* RouterControlPlane

            const summary = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(summary.decidedThreads, 1)
            assert.strictEqual(summary.outcomes[0]?.decisionKind, "unavailable")
            assert.strictEqual(summary.outcomes[0]?.fallback, true)
            const decisions = yield* (yield* SqlClient.SqlClient)<{
              readonly kind: string
              readonly reason: ReadonlyArray<string>
            }>`
              SELECT kind, reason FROM decisions
            `
            assert.deepStrictEqual(decisions, [
              {
                kind: "unavailable",
                reason: ["Router run ended without recording a decision"]
              }
            ])
          })
        )
      }
    )

    it.effect(
      "expires the claimed eval when the evaluator fails and isolates the thread failure",
      () => {
        const evaluator = makeEvaluator(() =>
          Effect.fail(
            new RouterEvaluatorError({
              operation: "fake.evaluate",
              message: "model transport failed"
            })
          )
        )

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

            const summary = yield* controlPlane.processUnevaluated({
              channelId: "1",
              routerSessionId: "1"
            })

            assert.strictEqual(summary.failedThreads, 1)
            assert.strictEqual(summary.decidedThreads, 0)
            assert.strictEqual(summary.outcomes[0]?.status, "failed")
            const evals = yield* (yield* SqlClient.SqlClient)<{
              readonly status: string
            }>`
              SELECT status FROM evals
            `
            assert.deepStrictEqual(evals, [{ status: "expired" }])
          }),
          { isolateThreadFailures: true }
        )
      }
    )

    it.effect(
      "does not evaluate triggers already linked in eval_triggers",
      () => {
        const evaluator = makeEvaluator()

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
                policy_version,
                status
              ) VALUES (
                1,
                1,
                1,
                'explicit',
                'U123',
                'policy-v1',
                'decided'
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
          })
        )
      }
    )

    it.effect(
      "does not candidate threads that have only unaddressed triggers",
      () => {
        const evaluator = makeEvaluator()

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
  }
)
