import { DateTime, Effect, Layer, Result, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import {
  RouterControlPlane,
  RouterDecision,
  RouterEvaluator,
  routerDecisionInstruction,
  RouterControlPlaneError,
  type ProcessUnevaluatedTriggers,
  type RouterControlPlaneConfig,
  type RouterControlPlaneSummary,
  type RouterControlPlaneThreadOutcome,
  type RouterEvaluationInput
} from "../domain/RouterControlPlane.js"
import { channelSettingsFromConfig } from "../domain/ChannelSettings.js"
import {
  DatabaseId,
  MandateStrength,
  TriggerAddressed,
  type SessionLogEntryType
} from "../domain/Runtime.js"

const CandidateThreadRow = Schema.Struct({
  thread_id: DatabaseId
})

const UnevaluatedTriggerRow = Schema.Struct({
  id: DatabaseId,
  thread_id: DatabaseId,
  source_id: DatabaseId,
  actor: Schema.NullOr(Schema.String),
  is_human: Schema.Boolean,
  addressed: Schema.NullOr(TriggerAddressed),
  occurred_at: Schema.DateTimeUtcFromDate,
  content_snapshot: Schema.String
})

const InsertedIdRow = Schema.Struct({
  id: DatabaseId
})

const RouterDecisionJson = Schema.fromJsonString(RouterDecision)
const decodeDatabaseId = Schema.decodeUnknownEffect(DatabaseId)
const decodeRouterDecision = Schema.decodeUnknownEffect(RouterDecisionJson, {
  onExcessProperty: "error"
})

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
    const normalized = Schema.decodeUnknownResult(Schema.Json)(
      JSON.parse(serialized)
    )
    return Result.isSuccess(normalized) ? normalized.success : null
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

/**
 * SQL implementation of the first Router control-plane integration slice.
 *
 * The layer requires `SqlClient.SqlClient` and the narrow `RouterEvaluator`
 * port. Each candidate thread is processed in its own transaction. Candidate
 * selection requires at least one unevaluated addressed trigger per thread;
 * unaddressed unevaluated triggers join the batch as context. The router
 * AgentSession row and Thread row are locked before evaluation, unevaluated
 * triggers are re-read inside the transaction, and the complete Eval chain is
 * written only after response JSON validates against `RouterDecision`.
 * Accepted decisions also create a pending Assignment in the same
 * transaction. Malformed responses roll back that thread's transaction; they
 * fail the pass unless `isolateThreadFailures` is enabled, in which case the
 * thread is reported as `failed` and remaining candidates still run.
 */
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

      const queryCandidateThreads = SqlSchema.findAll({
        Request: Schema.Struct({
          channelId: DatabaseId,
          limit: Schema.Int
        }),
        Result: CandidateThreadRow,
        execute: ({ channelId, limit }) => sql`
          SELECT tt.thread_id::text AS thread_id
          FROM trigger_threads tt
          JOIN triggers tr ON tr.id = tt.trigger_id
          JOIN threads th ON th.id = tt.thread_id
          JOIN sources s ON s.id = th.source_id
          WHERE s.channel_id = ${channelId}::bigint
            AND NOT EXISTS (
              SELECT 1
              FROM eval_triggers et
              WHERE et.trigger_id = tr.id
            )
          GROUP BY tt.thread_id
          HAVING COUNT(*) FILTER (WHERE tr.addressed IS NOT NULL) > 0
          ORDER BY tt.thread_id
          LIMIT ${limit}
        `
      })

      const queryUnevaluatedTriggers = SqlSchema.findAll({
        Request: Schema.Struct({
          threadId: DatabaseId,
          limit: Schema.Int
        }),
        Result: UnevaluatedTriggerRow,
        execute: ({ threadId, limit }) => sql`
          SELECT
            tr.id::text AS id,
            tt.thread_id::text AS thread_id,
            tr.source_id::text AS source_id,
            tr.actor,
            tr.is_human,
            tr.addressed,
            tr.occurred_at,
            tr.content_snapshot
          FROM trigger_threads tt
          JOIN triggers tr ON tr.id = tt.trigger_id
          WHERE tt.thread_id = ${threadId}::bigint
            AND NOT EXISTS (
              SELECT 1
              FROM eval_triggers et
              WHERE et.trigger_id = tr.id
            )
          ORDER BY tr.occurred_at, tr.id
          LIMIT ${limit}
        `
      })

      const insertEval = SqlSchema.findOne({
        Request: Schema.Struct({
          threadId: DatabaseId,
          routerSessionId: DatabaseId,
          primaryTriggerId: DatabaseId,
          strength: MandateStrength,
          actor: Schema.NullOr(Schema.String),
          basis: Schema.JsonObject,
          policyVersion: Schema.String
        }),
        Result: InsertedIdRow,
        execute: ({
          threadId,
          routerSessionId,
          primaryTriggerId,
          strength,
          actor,
          basis,
          policyVersion
        }) => sql`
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
            completed_at
          ) VALUES (
            ${threadId}::bigint,
            ${routerSessionId}::bigint,
            ${primaryTriggerId}::bigint,
            ${strength},
            'decided',
            ${actor},
            ${jsonText(basis)}::jsonb,
            ${policyVersion},
            clock_timestamp(),
            clock_timestamp()
          )
          RETURNING id::text AS id
        `
      })

      const insertDecision = SqlSchema.findOne({
        Request: Schema.Struct({
          evalId: DatabaseId,
          threadId: DatabaseId,
          kind: Schema.Literals(["accept", "ignore", "unavailable"]),
          strength: MandateStrength,
          policyVersion: Schema.String,
          reason: Schema.Json,
          audit: Schema.JsonObject
        }),
        Result: InsertedIdRow,
        execute: ({
          evalId,
          threadId,
          kind,
          strength,
          policyVersion,
          reason,
          audit
        }) => sql`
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
            ${kind},
            ${strength},
            ${policyVersion},
            ${jsonText(reason)}::jsonb,
            ${jsonText(audit)}::jsonb,
            clock_timestamp()
          )
          RETURNING id::text AS id
        `
      })

      const insertMandate = SqlSchema.findOne({
        Request: Schema.Struct({
          decisionId: DatabaseId,
          policyVersion: Schema.String,
          strength: MandateStrength,
          scope: Schema.String,
          actor: Schema.NullOr(Schema.String),
          basis: Schema.JsonObject
        }),
        Result: InsertedIdRow,
        execute: ({
          decisionId,
          policyVersion,
          strength,
          scope,
          actor,
          basis
        }) => sql`
          INSERT INTO mandates (
            decision_id,
            policy_version,
            strength,
            scope,
            actor,
            basis
          ) VALUES (
            ${decisionId}::bigint,
            ${policyVersion},
            ${strength},
            ${scope},
            ${actor},
            ${jsonText(basis)}::jsonb
          )
          RETURNING id::text AS id
        `
      })

      const insertTicket = SqlSchema.findOne({
        Request: Schema.Struct({
          channelId: DatabaseId,
          decisionId: DatabaseId,
          mandateId: DatabaseId,
          threadId: DatabaseId,
          primaryTriggerId: DatabaseId,
          alias: Schema.String,
          title: Schema.String
        }),
        Result: InsertedIdRow,
        execute: ({
          channelId,
          decisionId,
          mandateId,
          threadId,
          primaryTriggerId,
          alias,
          title
        }) => sql`
          INSERT INTO tickets (
            channel_id,
            decision_id,
            mandate_id,
            origin_thread_id,
            origin_trigger_id,
            alias,
            title
          ) VALUES (
            ${channelId}::bigint,
            ${decisionId}::bigint,
            ${mandateId}::bigint,
            ${threadId}::bigint,
            ${primaryTriggerId}::bigint,
            ${alias},
            ${title}
          )
          RETURNING id::text AS id
        `
      })

      const insertAssignment = SqlSchema.findOne({
        Request: Schema.Struct({
          ticketId: DatabaseId,
          alias: Schema.String
        }),
        Result: InsertedIdRow,
        execute: ({ ticketId, alias }) => sql`
          INSERT INTO assignments (ticket_id, alias)
          VALUES (${ticketId}::bigint, ${alias})
          RETURNING id::text AS id
        `
      })

      const insertInput = SqlSchema.findOne({
        Request: Schema.Struct({
          ticketId: DatabaseId,
          triggerId: DatabaseId,
          payload: Schema.JsonObject,
          isHuman: Schema.Boolean
        }),
        Result: InsertedIdRow,
        execute: ({ ticketId, triggerId, payload, isHuman }) => sql`
          INSERT INTO inputs (
            ticket_id,
            kind,
            trigger_id,
            payload,
            note,
            is_human,
            is_context
          ) VALUES (
            ${ticketId}::bigint,
            'trigger',
            ${triggerId}::bigint,
            ${jsonText(payload)}::jsonb,
            NULL,
            ${isHuman},
            FALSE
          )
          RETURNING id::text AS id
        `
      })

      const toEvaluationInput = (
        row: typeof UnevaluatedTriggerRow.Type
      ): RouterEvaluationInput => ({
        id: row.id,
        kind: "trigger",
        text: row.content_snapshot,
        threadId: row.thread_id,
        sourceId: row.source_id,
        occurredAt: DateTime.formatIso(row.occurred_at),
        ...(row.is_human ? { human: true } : {}),
        ...(row.addressed === null ? { context: true } : {})
      })

      const appendSessionLog = (input: {
        readonly sessionId: string
        readonly sequence: number
        readonly entryId: string
        readonly parentEntryId: string | null
        readonly entryType: SessionLogEntryType
        readonly customType: string | null
        readonly role: string | null
        readonly content: string | null
        readonly rawData: unknown
        readonly truncated: boolean
        readonly truncation: Schema.JsonObject | null
        readonly entryAt: string | null
      }) => sql`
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
          ${input.sessionId}::bigint,
          ${input.sequence},
          ${input.entryId},
          ${input.parentEntryId},
          ${input.entryType},
          ${input.customType},
          ${input.role},
          ${input.content},
          ${jsonText(input.rawData)}::jsonb,
          ${input.truncated},
          ${nullableJsonText(input.truncation)}::jsonb,
          COALESCE(${input.entryAt}::timestamptz, NOW())
        )
      `

      const processThread = Effect.fn("SqlRouterControlPlane.processThread")(
        function* (
          channelId: string,
          routerSessionId: string,
          threadId: string,
          instruction: string
        ) {
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              const sessions = yield* sql<{ readonly id: string }>`
                SELECT s.id::text AS id
                FROM agent_sessions s
                WHERE s.id = ${routerSessionId}::bigint
                  AND s.channel_id = ${channelId}::bigint
                  AND s.role = 'router'
                FOR UPDATE OF s
              `
              if (sessions.length === 0) {
                return yield* new RouterControlPlaneError({
                  operation: "processThread",
                  message: `Router session ${routerSessionId} does not exist in channel ${channelId}`
                })
              }

              const threads = yield* sql<{
                readonly thread_id: string
                readonly source_id: string
              }>`
                SELECT th.id::text AS thread_id, th.source_id::text AS source_id
                FROM threads th
                JOIN sources s ON s.id = th.source_id
                WHERE th.id = ${threadId}::bigint
                  AND s.channel_id = ${channelId}::bigint
                FOR UPDATE OF th
              `
              if (threads.length === 0) {
                return yield* new RouterControlPlaneError({
                  operation: "processThread",
                  message: `Thread ${threadId} does not exist in channel ${channelId}`
                })
              }

              const triggerRows = yield* queryUnevaluatedTriggers({
                threadId,
                limit: triggerLimitPerThread
              })
              if (triggerRows.length === 0) {
                return {
                  threadId,
                  status: "already-evaluated",
                  triggerIds: []
                } satisfies RouterControlPlaneThreadOutcome
              }

              const inputs = triggerRows.map(toEvaluationInput)
              const evaluation = yield* evaluator
                .evaluate({
                  channelId,
                  routerSessionId,
                  threadId,
                  inputs,
                  instruction
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new RouterControlPlaneError({
                        operation: "evaluateThread",
                        message: cause.message,
                        cause
                      })
                  )
                )

              const decision = yield* decodeRouterDecision(
                evaluation.responseText
              ).pipe(
                Effect.mapError(
                  (cause) =>
                    new RouterControlPlaneError({
                      operation: "decodeDecision",
                      message: `Router response for thread ${threadId} is not valid decision JSON: ${errorMessage(cause)}`,
                      cause
                    })
                )
              )

              const primaryTrigger = triggerRows[0]
              if (primaryTrigger === undefined) {
                return yield* new RouterControlPlaneError({
                  operation: "processThread",
                  message: `Thread ${threadId} produced an empty trigger batch`
                })
              }
              const triggerIds = triggerRows.map((trigger) => trigger.id)
              const strength = triggerRows.some(
                (trigger) => trigger.addressed !== null
              )
                ? "explicit"
                : "inferred"
              const actor = primaryTrigger.actor
              const basis = {
                batching: "thread",
                inputTriggerIds: triggerIds
              } satisfies Schema.JsonObject

              const evalRow = yield* insertEval({
                threadId,
                routerSessionId,
                primaryTriggerId: primaryTrigger.id,
                strength,
                actor,
                basis,
                policyVersion: config.policyVersion
              })

              for (const triggerId of triggerIds) {
                yield* sql`
                  INSERT INTO eval_triggers (eval_id, trigger_id)
                  VALUES (${evalRow.id}::bigint, ${triggerId}::bigint)
                `
              }

              const audit = {
                contract: "router-decision-json-v1",
                responseText: evaluation.responseText
              } satisfies Schema.JsonObject
              const decisionRow = yield* insertDecision({
                evalId: evalRow.id,
                threadId,
                kind: decision.kind,
                strength,
                policyVersion: config.policyVersion,
                reason: decision.reason ?? [],
                audit
              })

              let ticketId: string | undefined
              let assignmentId: string | undefined
              if (decision.kind === "accept") {
                const mandateRow = yield* insertMandate({
                  decisionId: decisionRow.id,
                  policyVersion: config.policyVersion,
                  strength,
                  scope: decision.scope,
                  actor,
                  basis: {
                    summary: decision.summary,
                    inputTriggerIds: triggerIds,
                    threadId
                  }
                })
                const ticketRow = yield* insertTicket({
                  channelId,
                  decisionId: decisionRow.id,
                  mandateId: mandateRow.id,
                  threadId,
                  primaryTriggerId: primaryTrigger.id,
                  alias: `ticket-decision-${decisionRow.id}`,
                  title: decision.title
                })
                ticketId = ticketRow.id

                const assignmentRow = yield* insertAssignment({
                  ticketId: ticketRow.id,
                  alias: `assignment-ticket-${ticketRow.id}`
                })
                assignmentId = assignmentRow.id

                yield* sql`
                  INSERT INTO thread_subscriptions (thread_id, ticket_id, is_context)
                  VALUES (${threadId}::bigint, ${ticketRow.id}::bigint, FALSE)
                `

                for (const trigger of triggerRows) {
                  yield* insertInput({
                    ticketId: ticketRow.id,
                    triggerId: trigger.id,
                    isHuman: trigger.is_human,
                    payload: {
                      decisionSummary: decision.summary,
                      mandateScope: decision.scope,
                      threadId,
                      sourceId: trigger.source_id,
                      occurredAt: DateTime.formatIso(trigger.occurred_at),
                      batchTriggerIds: triggerIds
                    }
                  })
                }

                const title = decision.title.trim()
                const acknowledgementTitle =
                  title.length <= 80 ? title : `${title.slice(0, 79)}…`
                yield* sql`
                  INSERT INTO outbox_messages (
                    thread_id,
                    ticket_id,
                    agent_session_id,
                    in_reply_to_trigger_id,
                    kind,
                    content,
                    target,
                    status,
                    sent_at
                  ) VALUES (
                    ${threadId}::bigint,
                    ${ticketRow.id}::bigint,
                    ${routerSessionId}::bigint,
                    ${primaryTrigger.id}::bigint,
                    'acknowledgement',
                    ${`I'll look into "${acknowledgementTitle}" and report back here.`},
                    ${jsonText({
                      transport: "dschat",
                      decisionId: decisionRow.id,
                      ticketId: ticketRow.id
                    })}::jsonb,
                    'sent',
                    NOW()
                  )
                `
              }

              const sequenceRows = yield* sql<{
                readonly next_sequence: number
              }>`
                SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence
                FROM session_logs
                WHERE session_id = ${routerSessionId}::bigint
              `
              let sequence = sequenceRows[0]?.next_sequence ?? 1
              let leafEntryId: string | null = null
              for (const entry of evaluation.sessionLogs) {
                yield* appendSessionLog({
                  sessionId: routerSessionId,
                  sequence,
                  entryId: entry.entryId,
                  parentEntryId: entry.parentEntryId ?? null,
                  entryType: entry.entryType,
                  customType: entry.customType ?? null,
                  role: entry.role ?? null,
                  content: entry.content ?? null,
                  rawData: entry.rawData,
                  truncated: entry.truncated ?? false,
                  truncation: entry.truncation ?? null,
                  entryAt: entry.entryAt ?? null
                })
                leafEntryId = entry.entryId
                sequence += 1
              }

              const decisionEntryId = `router-decision-${decisionRow.id}`
              const decisionEntryAt = new Date().toISOString()
              const decisionCustomType = "dstag.router.decision"
              yield* appendSessionLog({
                sessionId: routerSessionId,
                sequence,
                entryId: decisionEntryId,
                parentEntryId: leafEntryId,
                entryType: "custom",
                customType: decisionCustomType,
                role: null,
                content: `Router decision ${decision.kind} for thread ${threadId}`,
                rawData: {
                  type: "custom",
                  id: decisionEntryId,
                  parentId: leafEntryId,
                  timestamp: decisionEntryAt,
                  customType: decisionCustomType,
                  data: {
                    eventType: "control_plane_decision",
                    evalId: evalRow.id,
                    decisionId: decisionRow.id,
                    threadId,
                    triggerIds,
                    decisionKind: decision.kind,
                    ticketId: ticketId ?? null
                  }
                },
                truncated: false,
                truncation: null,
                entryAt: decisionEntryAt
              })

              return {
                threadId,
                status: "decided",
                triggerIds,
                evalId: evalRow.id,
                decisionId: decisionRow.id,
                decisionKind: decision.kind,
                ...(ticketId === undefined ? {} : { ticketId }),
                ...(assignmentId === undefined ? {} : { assignmentId })
              } satisfies RouterControlPlaneThreadOutcome
            })
          )
        }
      )

      const ignoreThreadBecauseRouterDisabled = Effect.fn(
        "SqlRouterControlPlane.ignoreThreadBecauseRouterDisabled"
      )(function* (
        channelId: string,
        routerSessionId: string,
        threadId: string
      ) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const sessions = yield* sql<{ readonly id: string }>`
              SELECT s.id::text AS id
              FROM agent_sessions s
              WHERE s.id = ${routerSessionId}::bigint
                AND s.channel_id = ${channelId}::bigint
                AND s.role = 'router'
              FOR UPDATE OF s
            `
            if (sessions.length === 0) {
              return yield* new RouterControlPlaneError({
                operation: "ignoreThreadBecauseRouterDisabled",
                message: `Router session ${routerSessionId} does not exist in channel ${channelId}`
              })
            }

            const triggerRows = yield* queryUnevaluatedTriggers({
              threadId,
              limit: triggerLimitPerThread
            })
            if (triggerRows.length === 0) {
              return {
                threadId,
                status: "already-evaluated",
                triggerIds: []
              } satisfies RouterControlPlaneThreadOutcome
            }

            const primaryTrigger = triggerRows[0]
            if (primaryTrigger === undefined) {
              return yield* new RouterControlPlaneError({
                operation: "ignoreThreadBecauseRouterDisabled",
                message: `Thread ${threadId} produced an empty trigger batch`
              })
            }
            const triggerIds = triggerRows.map((trigger) => trigger.id)
            const strength = triggerRows.some(
              (trigger) => trigger.addressed !== null
            )
              ? "explicit"
              : "inferred"
            const evalRow = yield* insertEval({
              threadId,
              routerSessionId,
              primaryTriggerId: primaryTrigger.id,
              strength,
              actor: primaryTrigger.actor,
              basis: {
                batching: "thread",
                inputTriggerIds: triggerIds,
                routerDisabled: true
              },
              policyVersion: config.policyVersion
            })

            for (const triggerId of triggerIds) {
              yield* sql`
                INSERT INTO eval_triggers (eval_id, trigger_id)
                VALUES (${evalRow.id}::bigint, ${triggerId}::bigint)
              `
            }

            const decisionRow = yield* insertDecision({
              evalId: evalRow.id,
              threadId,
              kind: "ignore",
              strength,
              policyVersion: config.policyVersion,
              reason: ["DS router is disabled for this channel"],
              audit: {
                contract: "channel-settings-v1",
                routerEnabled: false
              }
            })

            return {
              threadId,
              status: "decided",
              triggerIds,
              evalId: evalRow.id,
              decisionId: decisionRow.id,
              decisionKind: "ignore"
            } satisfies RouterControlPlaneThreadOutcome
          })
        )
      })

      const processUnevaluated = Effect.fn(
        "SqlRouterControlPlane.processUnevaluated"
      )(
        function* (input: ProcessUnevaluatedTriggers) {
          const channelId = yield* decodeDatabaseId(input.channelId)
          const routerSessionId = yield* decodeDatabaseId(input.routerSessionId)
          const channelRows = yield* sql<{
            readonly config: Record<string, unknown>
          }>`
            SELECT config
            FROM channels
            WHERE id = ${channelId}::bigint
            LIMIT 1
          `
          const channel = channelRows[0]
          if (channel === undefined) {
            return yield* new RouterControlPlaneError({
              operation: "processUnevaluated",
              message: `Channel ${channelId} does not exist`
            })
          }
          const settings = channelSettingsFromConfig(channel.config)
          const prompt = settings.router.prompt.trim()
          const instruction =
            prompt.length === 0
              ? routerDecisionInstruction
              : `${routerDecisionInstruction}

Channel-specific instructions:
${prompt}`
          const candidates = yield* queryCandidateThreads({
            channelId,
            limit: threadLimit
          })
          const isolate = config.isolateThreadFailures === true
          const outcomes = yield* Effect.forEach(
            candidates,
            (candidate) => {
              const processed = settings.router.enabled
                ? processThread(
                    channelId,
                    routerSessionId,
                    candidate.thread_id,
                    instruction
                  )
                : ignoreThreadBecauseRouterDisabled(
                    channelId,
                    routerSessionId,
                    candidate.thread_id
                  )
              return isolate
                ? processed.pipe(
                    Effect.catch((error) =>
                      Effect.succeed({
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
            triggersEvaluated: decided.reduce(
              (count, outcome) => count + outcome.triggerIds.length,
              0
            ),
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

      return RouterControlPlane.of({
        processUnevaluated
      })
    })
  )
