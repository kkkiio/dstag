import { DateTime, Effect, Layer, Result, Schema } from "effect"
import { SqlClient } from "effect/sql"
import {
  RouterControlPlane,
  RouterControlPlaneError,
  RouterEvaluator,
  routerOperationInstruction,
  type ProcessUnevaluatedTriggers,
  type RouterControlPlaneConfig,
  type RouterControlPlaneSummary,
  type RouterControlPlaneThreadOutcome,
  type RouterEvaluationInput,
  type RouterThreadEvaluation
} from "../domain/RouterControlPlane.js"
import { channelSettingsFromConfig } from "../domain/ChannelSettings.js"
import type { DecisionKind, SessionLogEntryType } from "../domain/Runtime.js"

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const toControlPlaneError = (operation: string) => (cause: unknown) =>
  cause instanceof RouterControlPlaneError
    ? cause
    : new RouterControlPlaneError({
        operation,
        message: errorMessage(cause),
        cause
      })

const jsonValue = (value: unknown): Schema.Json => {
  const direct = Schema.decodeUnknownResult(Schema.Json)(value)
  if (Result.isSuccess(direct)) return direct.success
  try {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) return null
    const decoded = Schema.decodeUnknownResult(Schema.Json)(
      JSON.parse(serialized)
    )
    return Result.isSuccess(decoded) ? decoded.success : null
  } catch {
    return null
  }
}

const jsonText = (value: unknown) => JSON.stringify(jsonValue(value))

const nullableJsonText = (value: Schema.JsonObject | null | undefined) =>
  value === null || value === undefined ? null : jsonText(value)

const positiveInteger = (value: number | undefined, fallback: number) => {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.floor(value))
}

interface TriggerRow {
  readonly id: string
  readonly thread_id: string
  readonly source_id: string
  readonly actor: string | null
  readonly is_human: boolean
  readonly addressed: "mention" | "direct" | null
  readonly occurred_at: Date | string
  readonly content_snapshot: string
  readonly url: string | null
}

interface EvalRow {
  readonly id: string
  readonly thread_id: string
  readonly primary_trigger_id: string | null
  readonly strength: "explicit" | "inferred"
  readonly actor: string | null
  readonly policy_version: string
}

const iso = (value: Date | string) =>
  value instanceof Date ? value.toISOString() : value

interface ClaimedEval {
  readonly evalId: string
  readonly threadId: string
  readonly triggerRows: ReadonlyArray<TriggerRow>
  readonly triggerIds: ReadonlyArray<string>
  readonly primaryTriggerId: string
  readonly strength: "explicit" | "inferred"
  readonly actor: string | null
}

type ClaimEvalResult = RouterControlPlaneThreadOutcome | ClaimedEval

const toEvaluationInput = (row: TriggerRow): RouterEvaluationInput => ({
  id: row.id,
  kind: "trigger",
  text: row.content_snapshot,
  threadId: row.thread_id,
  sourceId: row.source_id,
  occurredAt: iso(row.occurred_at),
  actor: row.actor,
  addressed: row.addressed,
  url: row.url,
  ...(row.is_human ? { human: true } : {}),
  ...(row.addressed === null ? { context: true } : {})
})

/** SQL implementation of claim-then-prompt Router control-plane processing. */
export const SqlRouterControlPlane = (
  config: RouterControlPlaneConfig
): Layer.Layer<
  RouterControlPlane,
  never,
  SqlClient.SqlClient | RouterEvaluator
> =>
  Layer.effect(
    RouterControlPlane,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const evaluator = yield* RouterEvaluator
      const threadLimit = positiveInteger(config.threadLimit, 16)
      const triggerLimitPerThread = positiveInteger(
        config.triggerLimitPerThread,
        32
      )
      const evalDeadlineSeconds = positiveInteger(
        config.evalDeadlineSeconds,
        300
      )

      const queryCandidateThreads = (channelId: string) =>
        sql<{ readonly thread_id: string }>`
          SELECT tt.thread_id::text AS thread_id
          FROM trigger_threads tt
          JOIN triggers tr ON tr.id = tt.trigger_id
          JOIN threads th ON th.id = tt.thread_id
          JOIN sources s ON s.id = th.source_id
          WHERE s.channel_id = ${channelId}::bigint
            AND NOT EXISTS (
              SELECT 1
              FROM evals active
              WHERE active.thread_id = tt.thread_id
                AND active.status = 'active'
            )
            AND NOT EXISTS (
              SELECT 1
              FROM eval_triggers et
              JOIN evals e ON e.id = et.eval_id
              WHERE et.trigger_id = tr.id
                AND et.requeued_at IS NULL
                AND e.status IN ('active', 'decided')
            )
            AND NOT EXISTS (
              SELECT 1
              FROM inputs delivered
              WHERE delivered.trigger_id = tr.id
                AND delivered.kind = 'trigger'
            )
          GROUP BY tt.thread_id
          HAVING COUNT(*) FILTER (WHERE tr.addressed IS NOT NULL) > 0
          ORDER BY tt.thread_id
          LIMIT ${threadLimit}
        `

      const queryUnevaluatedTriggers = (threadId: string) =>
        sql<TriggerRow>`
          SELECT
            tr.id::text AS id,
            tt.thread_id::text AS thread_id,
            tr.source_id::text AS source_id,
            tr.actor,
            tr.is_human,
            tr.addressed,
            tr.occurred_at,
            tr.content_snapshot,
            tr.url
          FROM trigger_threads tt
          JOIN triggers tr ON tr.id = tt.trigger_id
          WHERE tt.thread_id = ${threadId}::bigint
            AND NOT EXISTS (
              SELECT 1
              FROM eval_triggers et
              JOIN evals e ON e.id = et.eval_id
              WHERE et.trigger_id = tr.id
                AND et.requeued_at IS NULL
                AND e.status IN ('active', 'decided')
            )
            AND NOT EXISTS (
              SELECT 1
              FROM inputs delivered
              WHERE delivered.trigger_id = tr.id
                AND delivered.kind = 'trigger'
            )
          ORDER BY tr.occurred_at, tr.id
          LIMIT ${triggerLimitPerThread}
        `

      const claimEval = (
        channelId: string,
        routerSessionId: string,
        threadId: string,
        decision: "claim" | "ignore"
      ): Effect.Effect<ClaimEvalResult, RouterControlPlaneError, never> =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const sessions = yield* sql<{ readonly id: string }>`
              SELECT id::text AS id
              FROM agent_sessions
              WHERE id = ${routerSessionId}::bigint
                AND channel_id = ${channelId}::bigint
                AND role = 'router'
              LIMIT 1
              FOR UPDATE
            `
              if (sessions.length === 0) {
                return yield* new RouterControlPlaneError({
                  operation: "claimEval",
                  message: `Router session ${routerSessionId} does not exist in channel ${channelId}`
                })
              }
              const threads = yield* sql<{ readonly id: string }>`
              SELECT th.id::text AS id
              FROM threads th
              JOIN sources s ON s.id = th.source_id
              WHERE th.id = ${threadId}::bigint
                AND s.channel_id = ${channelId}::bigint
              LIMIT 1
              FOR UPDATE OF th
            `
              if (threads.length === 0) {
                return yield* new RouterControlPlaneError({
                  operation: "claimEval",
                  message: `Thread ${threadId} does not exist in channel ${channelId}`
                })
              }
              const active = yield* sql<{ readonly id: string }>`
              SELECT id::text AS id
              FROM evals
              WHERE thread_id = ${threadId}::bigint
                AND status = 'active'
              LIMIT 1
            `
              if (active.length > 0) {
                return {
                  threadId,
                  status: "already-evaluated",
                  triggerIds: []
                } satisfies RouterControlPlaneThreadOutcome
              }
              const triggerRows = yield* queryUnevaluatedTriggers(threadId)
              if (triggerRows.length === 0) {
                return {
                  threadId,
                  status: "already-evaluated",
                  triggerIds: []
                } satisfies RouterControlPlaneThreadOutcome
              }
              const primary =
                triggerRows.find((trigger) => trigger.addressed !== null) ??
                triggerRows[0]!
              const triggerIds = triggerRows.map((trigger) => trigger.id)
              const strength: "explicit" | "inferred" = triggerRows.some(
                (trigger) => trigger.addressed !== null
              )
                ? "explicit"
                : "inferred"
              const rows = yield* sql<{ readonly id: string }>`
              INSERT INTO evals (
                thread_id,
                router_session_id,
                primary_trigger_id,
                strength,
                status,
                actor,
                basis,
                policy_version,
                delivered_at,
                deadline,
                completed_at
              ) VALUES (
                ${threadId}::bigint,
                ${routerSessionId}::bigint,
                ${primary.id}::bigint,
                ${strength},
                'active',
                ${primary.actor},
                ${jsonText({
                  batching: "thread",
                  inputTriggerIds: triggerIds,
                  routerDisabled: decision === "ignore"
                })}::jsonb,
                ${config.policyVersion},
                clock_timestamp(),
                clock_timestamp() + (${evalDeadlineSeconds} * INTERVAL '1 second'),
                NULL
              )
              RETURNING id::text AS id
            `
              const evalId = rows[0]!.id
              for (const triggerId of triggerIds) {
                yield* sql`
                INSERT INTO eval_triggers (eval_id, trigger_id)
                VALUES (${evalId}::bigint, ${triggerId}::bigint)
                ON CONFLICT (eval_id, trigger_id) DO NOTHING
              `
              }
              return {
                evalId,
                threadId,
                triggerRows,
                triggerIds,
                primaryTriggerId: primary.id,
                strength,
                actor: primary.actor
              }
            })
          )
          .pipe(Effect.mapError(toControlPlaneError("claimEval")))

      const appendSessionLogs = (
        routerSessionId: string,
        evaluation: RouterThreadEvaluation
      ) =>
        sql.withTransaction(
          Effect.gen(function* () {
            const sequenceRows = yield* sql<{ readonly next_sequence: number }>`
              SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence
              FROM session_logs
              WHERE session_id = ${routerSessionId}::bigint
            `
            let sequence = sequenceRows[0]?.next_sequence ?? 1
            for (const entry of evaluation.sessionLogs) {
              yield* sql`
                INSERT INTO session_logs (
                  session_id,
                  sequence,
                  entry_id,
                  parent_entry_id,
                  entry_type,
                  custom_type,
                  role,
                  content,
                  raw_data,
                  truncated,
                  truncation,
                  entry_at
                ) VALUES (
                  ${routerSessionId}::bigint,
                  ${sequence},
                  ${entry.entryId},
                  ${entry.parentEntryId ?? null},
                  ${entry.entryType},
                  ${entry.customType ?? null},
                  ${entry.role ?? null},
                  ${entry.content ?? null},
                  ${jsonText(entry.rawData)}::jsonb,
                  ${entry.truncated ?? false},
                  ${nullableJsonText(entry.truncation)}::jsonb,
                  COALESCE(${entry.entryAt ?? null}::timestamptz, NOW())
                )
                ON CONFLICT (session_id, entry_id) DO NOTHING
              `
              sequence += 1
            }
          })
        )

      const decisionOutcome = (
        threadId: string,
        evalId: string,
        triggerIds: ReadonlyArray<string>,
        fallback: boolean
      ) =>
        Effect.gen(function* () {
          const rows = yield* sql<{
            readonly decision_id: string
            readonly kind: DecisionKind
            readonly ticket_id: string | null
          }>`
            SELECT d.id::text AS decision_id, d.kind, t.id::text AS ticket_id
            FROM decisions d
            LEFT JOIN tickets t ON t.decision_id = d.id
            WHERE d.eval_id = ${evalId}::bigint
            LIMIT 1
          `
          const decision = rows[0]
          if (decision === undefined) return undefined
          const assignment =
            decision.ticket_id === null
              ? undefined
              : (yield* sql<{ readonly id: string }>`
                SELECT id::text AS id
                FROM assignments
                WHERE ticket_id = ${decision.ticket_id}::bigint
                ORDER BY created_at, id
                LIMIT 1
              `)[0]
          return {
            threadId,
            status: "decided",
            triggerIds,
            evalId,
            decisionId: decision.decision_id,
            decisionKind: decision.kind,
            ...(decision.ticket_id === null
              ? {}
              : { ticketId: decision.ticket_id }),
            ...(assignment === undefined
              ? {}
              : { assignmentId: assignment.id }),
            fallback
          } satisfies RouterControlPlaneThreadOutcome
        })

      const fallbackUnavailable = (
        evalId: string,
        threadId: string,
        triggerIds: ReadonlyArray<string>,
        evaluation: RouterThreadEvaluation
      ) =>
        sql.withTransaction(
          Effect.gen(function* () {
            const existing = yield* decisionOutcome(
              threadId,
              evalId,
              triggerIds,
              false
            )
            if (existing !== undefined) return existing
            const evalRows = yield* sql<EvalRow & { readonly status: string }>`
              SELECT id::text AS id, thread_id::text AS thread_id,
                primary_trigger_id::text AS primary_trigger_id,
                strength, actor, policy_version, status
              FROM evals
              WHERE id = ${evalId}::bigint
              LIMIT 1
              FOR UPDATE
            `
            const evaluationRow = evalRows[0]
            if (evaluationRow === undefined) {
              return yield* new RouterControlPlaneError({
                operation: "fallbackUnavailable",
                message: `Eval ${evalId} does not exist`
              })
            }
            const decidedWhileWaiting = yield* decisionOutcome(
              threadId,
              evalId,
              triggerIds,
              false
            )
            if (decidedWhileWaiting !== undefined) return decidedWhileWaiting
            if (evaluationRow.status !== "active") {
              return {
                threadId,
                status: "expired",
                triggerIds,
                evalId
              } satisfies RouterControlPlaneThreadOutcome
            }
            const inserted = yield* sql<{ readonly id: string }>`
              INSERT INTO decisions (
                eval_id,
                thread_id,
                kind,
                strength,
                policy_version,
                reason,
                audit,
                decided_at
              ) VALUES (
                ${evalId}::bigint,
                ${threadId}::bigint,
                'unavailable',
                ${evaluationRow.strength},
                ${evaluationRow.policy_version},
                ${jsonText(["Router run ended without recording a decision"])}::jsonb,
                ${jsonText({
                  contract: "control-plane-fallback/v1",
                  responseText: evaluation.responseText.slice(0, 4000)
                })}::jsonb,
                clock_timestamp()
              )
              RETURNING id::text AS id
            `
            yield* sql`
              UPDATE evals
              SET status = 'decided', completed_at = clock_timestamp()
              WHERE id = ${evalId}::bigint
            `
            return {
              threadId,
              status: "decided",
              triggerIds,
              evalId,
              decisionId: inserted[0]!.id,
              decisionKind: "unavailable",
              fallback: true
            } satisfies RouterControlPlaneThreadOutcome
          })
        )

      const expireEval = (evalId: string) =>
        sql`
          UPDATE evals
          SET status = 'expired', completed_at = clock_timestamp()
          WHERE id = ${evalId}::bigint
            AND status = 'active'
        `

      const ignoreBecauseRouterDisabled = (
        channelId: string,
        routerSessionId: string,
        threadId: string
      ) =>
        Effect.gen(function* () {
          const claimed = yield* claimEval(
            channelId,
            routerSessionId,
            threadId,
            "ignore"
          )
          if ("status" in claimed) return claimed
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              const inserted = yield* sql<{ readonly id: string }>`
                INSERT INTO decisions (
                  eval_id,
                  thread_id,
                  kind,
                  strength,
                  policy_version,
                  reason,
                  audit,
                  decided_at
                ) VALUES (
                  ${claimed.evalId}::bigint,
                  ${threadId}::bigint,
                  'ignore',
                  ${claimed.strength},
                  ${config.policyVersion},
                  ${jsonText(["DS router is disabled for this channel"])}::jsonb,
                  ${jsonText({ contract: "channel-settings/v1", routerEnabled: false })}::jsonb,
                  clock_timestamp()
                )
                RETURNING id::text AS id
              `
              yield* sql`
                UPDATE evals
                SET status = 'decided', completed_at = clock_timestamp()
                WHERE id = ${claimed.evalId}::bigint
              `
              return {
                threadId,
                status: "decided",
                triggerIds: claimed.triggerIds,
                evalId: claimed.evalId,
                decisionId: inserted[0]!.id,
                decisionKind: "ignore"
              } satisfies RouterControlPlaneThreadOutcome
            })
          )
        })

      const processThread = (
        channelId: string,
        routerSessionId: string,
        threadId: string,
        instruction: string
      ) =>
        Effect.gen(function* () {
          const claimed = yield* claimEval(
            channelId,
            routerSessionId,
            threadId,
            "claim"
          )
          if ("status" in claimed) return claimed

          const evaluationResult = yield* evaluator
            .evaluate({
              channelId,
              routerSessionId,
              threadId,
              evalId: claimed.evalId,
              primaryTriggerId: claimed.primaryTriggerId,
              strength: claimed.strength,
              inputs: claimed.triggerRows.map(toEvaluationInput),
              instruction
            })
            .pipe(Effect.result)

          if (Result.isFailure(evaluationResult)) {
            yield* expireEval(claimed.evalId)
            return yield* new RouterControlPlaneError({
              operation: "evaluateThread",
              message: evaluationResult.failure.message,
              cause: evaluationResult.failure
            })
          }

          const evaluation = evaluationResult.success
          yield* appendSessionLogs(routerSessionId, evaluation).pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                `Could not append router session logs for eval ${claimed.evalId}: ${errorMessage(error)}`
              )
            )
          )
          return yield* fallbackUnavailable(
            claimed.evalId,
            threadId,
            claimed.triggerIds,
            evaluation
          )
        })

      const deliverSubscribedInputs = (channelId: string) =>
        Effect.gen(function* () {
          const rows = yield* sql<TriggerRow & { readonly ticket_id: string }>`
            SELECT
              tr.id::text AS id,
              tt.thread_id::text AS thread_id,
              tr.source_id::text AS source_id,
              tr.actor,
              tr.is_human,
              tr.addressed,
              tr.occurred_at,
              tr.content_snapshot,
              tr.url,
              ts.ticket_id::text AS ticket_id
            FROM trigger_threads tt
            JOIN triggers tr ON tr.id = tt.trigger_id
            JOIN threads th ON th.id = tt.thread_id
            JOIN sources s ON s.id = th.source_id
            JOIN thread_subscriptions ts
              ON ts.thread_id = tt.thread_id
             AND ts.dropped_at IS NULL
            JOIN tickets t
              ON t.id = ts.ticket_id
             AND t.status = 'open'
            WHERE s.channel_id = ${channelId}::bigint
              AND NOT EXISTS (
                SELECT 1
                FROM inputs existing
                WHERE existing.ticket_id = ts.ticket_id
                  AND existing.trigger_id = tr.id
                  AND existing.kind = 'trigger'
              )
              AND NOT EXISTS (
                SELECT 1
                FROM eval_triggers et
                JOIN evals e ON e.id = et.eval_id
                WHERE et.trigger_id = tr.id
                  AND et.requeued_at IS NULL
                  AND e.status IN ('active', 'decided')
              )
            ORDER BY tr.occurred_at, tr.id, ts.ticket_id
            LIMIT 200
          `
          yield* sql.withTransaction(
            Effect.forEach(
              rows,
              (row) =>
                sql`
                INSERT INTO inputs (
                  ticket_id,
                  kind,
                  trigger_id,
                  payload,
                  note,
                  is_human,
                  is_context
                ) VALUES (
                  ${row.ticket_id}::bigint,
                  'trigger',
                  ${row.id}::bigint,
                  ${jsonText({
                    subscriptionFanout: true,
                    threadId: row.thread_id,
                    sourceId: row.source_id,
                    occurredAt: iso(row.occurred_at)
                  })}::jsonb,
                  NULL,
                  ${row.is_human},
                  FALSE
                )
              `,
              { concurrency: 1 }
            )
          )
          return rows.length
        })

      const processUnevaluated = Effect.fn(
        "SqlRouterControlPlane.processUnevaluated"
      )(
        function* (input: ProcessUnevaluatedTriggers) {
          const channelRows = yield* sql<{
            readonly config: Record<string, unknown>
          }>`
            SELECT config
            FROM channels
            WHERE id = ${input.channelId}::bigint
            LIMIT 1
          `
          const channel = channelRows[0]
          if (channel === undefined) {
            return yield* new RouterControlPlaneError({
              operation: "processUnevaluated",
              message: `Channel ${input.channelId} does not exist`
            })
          }

          const expired = yield* sql<{ readonly id: string }>`
            UPDATE evals e
            SET status = 'expired', completed_at = clock_timestamp()
            FROM threads th, sources s
            WHERE e.thread_id = th.id
              AND th.source_id = s.id
              AND s.channel_id = ${input.channelId}::bigint
              AND e.status = 'active'
              AND e.deadline IS NOT NULL
              AND e.deadline < clock_timestamp()
            RETURNING e.id::text AS id
          `

          const settings = channelSettingsFromConfig(channel.config)
          const prompt = settings.router.prompt.trim()
          const instruction =
            prompt.length === 0
              ? routerOperationInstruction
              : `${routerOperationInstruction}\n\nChannel-specific instructions:\n${prompt}`
          const subscriptionInputsCreated = yield* deliverSubscribedInputs(
            input.channelId
          )
          const candidates = yield* queryCandidateThreads(input.channelId)
          const isolate = config.isolateThreadFailures === true
          const outcomes = yield* Effect.forEach(
            candidates,
            (candidate) => {
              const processed: Effect.Effect<
                RouterControlPlaneThreadOutcome,
                unknown,
                never
              > = settings.router.enabled
                ? processThread(
                    input.channelId,
                    input.routerSessionId,
                    candidate.thread_id,
                    instruction
                  )
                : ignoreBecauseRouterDisabled(
                    input.channelId,
                    input.routerSessionId,
                    candidate.thread_id
                  )
              return isolate
                ? processed.pipe(
                    Effect.catch((error) =>
                      Effect.succeed<RouterControlPlaneThreadOutcome>({
                        threadId: candidate.thread_id,
                        status: "failed",
                        triggerIds: [],
                        errorMessage: errorMessage(error)
                      } satisfies RouterControlPlaneThreadOutcome)
                    )
                  )
                : processed
            },
            { concurrency: 1 }
          )
          const decided = outcomes.filter(
            (outcome) => outcome.status === "decided"
          )
          return {
            candidateThreads: outcomes.length,
            decidedThreads: decided.length,
            failedThreads: outcomes.filter(
              (outcome) => outcome.status === "failed"
            ).length,
            expiredEvals:
              expired.length +
              outcomes.filter((outcome) => outcome.status === "expired").length,
            triggersEvaluated: decided.reduce(
              (count, outcome) => count + outcome.triggerIds.length,
              0
            ),
            subscriptionInputsCreated,
            ticketsCreated: decided.filter(
              (outcome) => outcome.decisionKind === "accept"
            ).length,
            assignmentsCreated: decided.filter(
              (outcome) => outcome.assignmentId !== undefined
            ).length,
            outcomes
          } satisfies RouterControlPlaneSummary
        },
        Effect.mapError(toControlPlaneError("processUnevaluated"))
      )

      return RouterControlPlane.of({ processUnevaluated })
    })
  )
