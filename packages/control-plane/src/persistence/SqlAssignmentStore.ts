import {
  AssignmentStore,
  SchedulerStoreError,
  type MarkAssignmentStarted,
  type MarkInputsDelivered,
  type RecordWorkerFailure,
  type RecordWorkerObservation,
  type SchedulerAssignment,
  type SchedulerInput,
  type WorkerStatus
} from "@dstag/worker-scheduler"
import { Effect, Layer, Option, Result, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import {
  AssignmentState,
  DatabaseId,
  InputKind,
  WorkerBindingSnapshot
} from "../domain/Runtime.js"

const SchedulerInputRow = Schema.Struct({
  id: DatabaseId,
  kind: InputKind,
  text: Schema.String,
  human: Schema.Boolean,
  context: Schema.Boolean
})

const ActiveAssignmentRow = Schema.Struct({
  assignment_id: DatabaseId,
  ticket_id: DatabaseId,
  title: Schema.String,
  mandate_scope: Schema.String,
  state: AssignmentState,
  worker_binding: Schema.NullOr(WorkerBindingSnapshot),
  worker_cursor: Schema.NullOr(Schema.String),
  inputs: Schema.Array(SchedulerInputRow)
})

const AssignmentContextRow = Schema.Struct({
  assignment_id: DatabaseId,
  ticket_id: DatabaseId,
  channel_id: DatabaseId,
  origin_thread_id: DatabaseId,
  origin_trigger_id: DatabaseId,
  agent_session_id: Schema.NullOr(DatabaseId),
  parent_session_id: Schema.NullOr(DatabaseId),
  state: AssignmentState
})

const InsertedSessionRow = Schema.Struct({
  id: DatabaseId
})

const decodeDatabaseId = Schema.decodeUnknownEffect(DatabaseId)

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const toStoreError = (operation: string) => (cause: unknown) =>
  cause instanceof SchedulerStoreError
    ? cause
    : new SchedulerStoreError({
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

const workerSessionStatus = (status: WorkerStatus) => {
  switch (status) {
    case "running":
      return "running" as const
    case "waiting":
    case "suspended":
      return "waiting" as const
    case "finished":
      return "ended" as const
    case "failed":
      return "failed" as const
  }
}

const isTerminalWorkerStatus = (status: WorkerStatus) =>
  status === "finished" || status === "failed"

const toSchedulerInput = (
  row: typeof SchedulerInputRow.Type
): SchedulerInput => ({
  id: row.id,
  kind: row.kind,
  text: row.text,
  ...(row.human ? { human: true } : {}),
  ...(row.context ? { context: true } : {})
})

const toSchedulerAssignment = (
  row: typeof ActiveAssignmentRow.Type
): SchedulerAssignment => ({
  assignmentId: row.assignment_id,
  ticketId: row.ticket_id,
  title: row.title,
  mandateScope: row.mandate_scope,
  state: row.state,
  worker: row.worker_binding ?? undefined,
  inputs: row.inputs.map(toSchedulerInput),
  cursor: row.worker_cursor ?? undefined
})

/**
 * SQL implementation of the scheduler's durable `AssignmentStore` port.
 *
 * The layer requires `SqlClient.SqlClient` and provides `AssignmentStore`. It
 * projects pending and running assignments together with ticket titles,
 * mandate scopes, undelivered inputs, and the worker binding and cursor stored
 * in the worker session's `state_snapshot`. Input delivery and observation
 * writes are transactional. Worker terminal states end only the Assignment;
 * this layer never updates Ticket state or Ticket outcome.
 */
export const SqlAssignmentStore: Layer.Layer<
  AssignmentStore,
  never,
  SqlClient.SqlClient
> = Layer.effect(
  AssignmentStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    const queryActiveAssignments = SqlSchema.findAll({
      Request: Schema.Void,
      Result: ActiveAssignmentRow,
      execute: () => sql`
        SELECT
          a.id::text AS assignment_id,
          a.ticket_id::text AS ticket_id,
          t.title,
          m.scope AS mandate_scope,
          a.state,
          s.state_snapshot -> 'worker' AS worker_binding,
          s.state_snapshot ->> 'cursor' AS worker_cursor,
          COALESCE(input_batch.inputs, '[]'::jsonb) AS inputs
        FROM assignments a
        JOIN tickets t ON t.id = a.ticket_id
        JOIN mandates m ON m.id = t.mandate_id
        LEFT JOIN agent_sessions s ON s.id = a.agent_session_id
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', i.id::text,
              'kind', i.kind,
              'text', COALESCE(
                i.note,
                tr.content_snapshot,
                (i.payload ->> 'text'),
                (i.payload ->> 'message'),
                ''
              ),
              'human', i.is_human,
              'context', i.is_context
            ) ORDER BY i.created_at, i.id
          ) AS inputs
          FROM inputs i
          LEFT JOIN triggers tr ON tr.id = i.trigger_id
          WHERE i.ticket_id = a.ticket_id
            AND i.delivered_at IS NULL
        ) input_batch ON TRUE
        WHERE a.state IN ('pending', 'running')
        ORDER BY a.created_at, a.id
      `
    })

    const queryAssignmentContext = SqlSchema.findOneOption({
      Request: Schema.Struct({ assignmentId: DatabaseId }),
      Result: AssignmentContextRow,
      execute: ({ assignmentId }) => sql`
        SELECT
          a.id::text AS assignment_id,
          a.ticket_id::text AS ticket_id,
          t.channel_id::text AS channel_id,
          t.origin_thread_id::text AS origin_thread_id,
          t.origin_trigger_id::text AS origin_trigger_id,
          a.agent_session_id::text AS agent_session_id,
          e.router_session_id::text AS parent_session_id,
          a.state
        FROM assignments a
        JOIN tickets t ON t.id = a.ticket_id
        JOIN decisions d ON d.id = t.decision_id
        JOIN evals e ON e.id = d.eval_id
        WHERE a.id = ${assignmentId}::bigint
      `
    })

    const insertWorkerSession = SqlSchema.findOne({
      Request: Schema.Struct({
        channelId: DatabaseId,
        parentSessionId: Schema.NullOr(DatabaseId),
        alias: Schema.String,
        worker: WorkerBindingSnapshot
      }),
      Result: InsertedSessionRow,
      execute: ({ channelId, parentSessionId, alias, worker }) => sql`
        INSERT INTO agent_sessions (
          channel_id,
          parent_session_id,
          alias,
          role,
          status,
          state_snapshot
        ) VALUES (
          ${channelId}::bigint,
          ${parentSessionId}::bigint,
          ${alias},
          'worker',
          'running',
          ${jsonText({ worker })}::jsonb
        )
        RETURNING id::text AS id
      `
    })

    const requireAssignmentContext = (
      operation: string,
      assignmentId: string
    ) =>
      Effect.gen(function* () {
        const context = yield* queryAssignmentContext({ assignmentId })
        if (Option.isNone(context)) {
          return yield* new SchedulerStoreError({
            operation,
            message: `Assignment ${assignmentId} does not exist`
          })
        }
        return context.value
      })

    const markInputDelivered = (
      operation: string,
      assignmentId: string,
      inputId: string
    ) =>
      Effect.gen(function* () {
        const rows = yield* sql`
          UPDATE inputs
          SET
            delivered_to_assignment_id = ${assignmentId}::bigint,
            delivered_at = COALESCE(delivered_at, NOW())
          WHERE id = ${inputId}::bigint
            AND ticket_id = (
              SELECT ticket_id FROM assignments WHERE id = ${assignmentId}::bigint
            )
            AND (
              delivered_to_assignment_id IS NULL
              OR delivered_to_assignment_id = ${assignmentId}::bigint
            )
          RETURNING id
        `
        if (rows.length === 0) {
          return yield* new SchedulerStoreError({
            operation,
            message: `Input ${inputId} is not deliverable to assignment ${assignmentId}`
          })
        }
      })

    const lockSession = (operation: string, sessionId: string) =>
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT id
          FROM agent_sessions
          WHERE id = ${sessionId}::bigint
          FOR UPDATE
        `
        if (rows.length === 0) {
          return yield* new SchedulerStoreError({
            operation,
            message: `Agent session ${sessionId} does not exist`
          })
        }

        const sequenceRows = yield* sql<{ readonly next_sequence: number }>`
          SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence
          FROM session_logs
          WHERE session_id = ${sessionId}::bigint
        `
        return sequenceRows[0]?.next_sequence ?? 1
      })

    const appendSessionLog = (input: {
      readonly sessionId: string
      readonly sequence: number
      readonly entryId: string
      readonly entryType: "message" | "custom"
      readonly customType?: string
      readonly role?: string
      readonly content: string | null
      readonly data: unknown
    }) => {
      const entryAt = new Date().toISOString()
      const rawData =
        input.entryType === "message"
          ? {
              type: "message",
              id: input.entryId,
              parentId: null,
              timestamp: entryAt,
              message: {
                role: input.role ?? "system",
                content: input.content ?? ""
              },
              metadata: jsonValue(input.data)
            }
          : {
              type: "custom",
              id: input.entryId,
              parentId: null,
              timestamp: entryAt,
              customType: input.customType,
              data: jsonValue(input.data)
            }
      return sql`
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
          NULL,
          ${input.entryType},
          ${input.customType ?? null},
          ${input.role ?? null},
          ${input.content},
          ${jsonText(rawData)}::jsonb,
          FALSE,
          NULL,
          ${entryAt}::timestamptz
        )
      `
    }

    const listActive = () =>
      queryActiveAssignments(undefined).pipe(
        Effect.map((rows) => rows.map(toSchedulerAssignment)),
        Effect.mapError(toStoreError("listActive")),
        Effect.withSpan("SqlAssignmentStore.listActive")
      )

    const markStarted = Effect.fn("SqlAssignmentStore.markStarted")(
      function* (input: MarkAssignmentStarted) {
        const assignmentId = yield* decodeDatabaseId(input.assignmentId)
        const inputIds = yield* Effect.forEach(
          [...new Set(input.inputIds)],
          (inputId) => decodeDatabaseId(inputId)
        )

        yield* sql.withTransaction(
          Effect.gen(function* () {
            const context = yield* requireAssignmentContext(
              "markStarted",
              assignmentId
            )
            let sessionId = context.agent_session_id

            if (sessionId === null) {
              const workerAlias = `assignment-${assignmentId}-worker`
              const inserted = yield* insertWorkerSession({
                channelId: context.channel_id,
                parentSessionId: context.parent_session_id,
                alias: workerAlias,
                worker: input.binding
              })
              sessionId = inserted.id
            } else {
              yield* sql`
                UPDATE agent_sessions
                SET
                  status = 'running',
                  state_snapshot = state_snapshot || ${jsonText({ worker: input.binding })}::jsonb,
                  ended_at = NULL,
                  updated_at = NOW()
                WHERE id = ${sessionId}::bigint
              `
            }

            yield* sql`
              UPDATE assignments
              SET
                agent_session_id = ${sessionId}::bigint,
                state = 'running',
                started_at = COALESCE(started_at, NOW()),
                delivered_at = COALESCE(delivered_at, NOW()),
                delivery_error = NULL,
                delivery_failed_at = NULL
              WHERE id = ${assignmentId}::bigint
            `

            for (const inputId of inputIds) {
              yield* markInputDelivered("markStarted", assignmentId, inputId)
            }
          })
        )
      },
      Effect.mapError(toStoreError("markStarted"))
    )

    const markInputsDelivered = Effect.fn(
      "SqlAssignmentStore.markInputsDelivered"
    )(
      function* (input: MarkInputsDelivered) {
        const assignmentId = yield* decodeDatabaseId(input.assignmentId)
        const inputIds = yield* Effect.forEach(
          [...new Set(input.inputIds)],
          (inputId) => decodeDatabaseId(inputId)
        )

        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* requireAssignmentContext("markInputsDelivered", assignmentId)
            for (const inputId of inputIds) {
              yield* markInputDelivered(
                "markInputsDelivered",
                assignmentId,
                inputId
              )
            }
          })
        )
      },
      Effect.mapError(toStoreError("markInputsDelivered"))
    )

    const recordObservation = Effect.fn("SqlAssignmentStore.recordObservation")(
      function* (input: RecordWorkerObservation) {
        const assignmentId = yield* decodeDatabaseId(input.assignmentId)

        yield* sql.withTransaction(
          Effect.gen(function* () {
            const context = yield* requireAssignmentContext(
              "recordObservation",
              assignmentId
            )
            if (context.agent_session_id === null) {
              return yield* new SchedulerStoreError({
                operation: "recordObservation",
                message: `Assignment ${assignmentId} has no worker session for observation recording`
              })
            }

            const sessionId = context.agent_session_id
            const observation = input.observation
            const report = observation.report
            const sessionStatus = workerSessionStatus(observation.status)
            const terminal = isTerminalWorkerStatus(observation.status)
            const idle =
              observation.status === "waiting" ||
              observation.status === "suspended"
            const snapshotPatch: Record<string, unknown> = {
              workerStatus: observation.status
            }
            if (observation.cursor !== undefined) {
              snapshotPatch.cursor = observation.cursor
            }

            let sequence = yield* lockSession("recordObservation", sessionId)
            const previousRows = yield* sql<{
              readonly worker_status: string | null
            }>`
              SELECT state_snapshot ->> 'workerStatus' AS worker_status
              FROM agent_sessions
              WHERE id = ${sessionId}::bigint
            `
            const previousWorkerStatus = previousRows[0]?.worker_status ?? null
            if (
              previousWorkerStatus === observation.status &&
              observation.messages.length === 0
            ) {
              return
            }

            yield* sql`
              UPDATE agent_sessions
              SET
                status = ${sessionStatus},
                summary = COALESCE(${report?.summary ?? null}, summary),
                state_snapshot = state_snapshot || ${jsonText(snapshotPatch)}::jsonb,
                ended_at = CASE
                  WHEN ${terminal} THEN COALESCE(ended_at, NOW())
                  ELSE ended_at
                END,
                updated_at = NOW()
              WHERE id = ${sessionId}::bigint
            `

            yield* sql`
              UPDATE assignments
              SET
                state = CASE
                  WHEN ${terminal} THEN 'ended'
                  ELSE state
                END,
                report_state = COALESCE(${report?.state ?? null}, report_state),
                report_summary = COALESCE(${report?.summary ?? null}, report_summary),
                reported_at = CASE
                  WHEN ${report !== undefined} THEN NOW()
                  ELSE reported_at
                END,
                idle_at = CASE
                  WHEN ${idle} THEN COALESCE(idle_at, NOW())
                  WHEN ${observation.status === "running"} THEN NULL
                  ELSE idle_at
                END,
                ended_at = CASE
                  WHEN ${terminal} THEN COALESCE(ended_at, NOW())
                  ELSE ended_at
                END,
                ended_reason = CASE
                  WHEN ${terminal} THEN ${`worker_${observation.status}`}
                  ELSE ended_reason
                END
              WHERE id = ${assignmentId}::bigint
            `

            if (terminal && report !== undefined) {
              const completionRows = yield* sql<{ readonly id: string }>`
                SELECT id::text AS id
                FROM outbox_messages
                WHERE ticket_id = ${context.ticket_id}::bigint
                  AND kind = 'reply'
                  AND target ->> 'assignmentId' = ${assignmentId}
                LIMIT 1
              `
              if (completionRows.length === 0) {
                const content =
                  report.state === "ready"
                    ? report.summary
                    : report.state === "failed" || report.state === "dropped"
                      ? "I couldn't complete this work."
                      : `Work ended before completion: ${report.summary}`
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
                    ${context.origin_thread_id}::bigint,
                    ${context.ticket_id}::bigint,
                    ${sessionId}::bigint,
                    ${context.origin_trigger_id}::bigint,
                    'reply',
                    ${content},
                    ${jsonText({
                      transport: "dschat",
                      assignmentId,
                      reportState: report.state
                    })}::jsonb,
                    'sent',
                    NOW()
                  )
                `
              }
            }

            for (const message of observation.messages) {
              const role =
                message.source === "worker"
                  ? "assistant"
                  : message.source === "user"
                    ? "user"
                    : "system"
              yield* appendSessionLog({
                sessionId,
                sequence,
                entryId: `worker-message-${message.eventId}`,
                entryType: "message",
                role,
                content: message.text,
                data: {
                  eventId: message.eventId,
                  source: message.source,
                  createdAt: message.createdAt
                }
              })
              sequence += 1
            }

            if (previousWorkerStatus !== observation.status) {
              yield* appendSessionLog({
                sessionId,
                sequence,
                entryId: `worker-status-${assignmentId}-${sequence}`,
                entryType: "custom",
                customType: "dstag.worker.status",
                content: `Worker ${observation.status}`,
                data: {
                  status: observation.status,
                  cursor: observation.cursor ?? null
                }
              })
            }
          })
        )
      },
      Effect.mapError(toStoreError("recordObservation"))
    )

    const recordWorkerFailure = Effect.fn(
      "SqlAssignmentStore.recordWorkerFailure"
    )(
      function* (input: RecordWorkerFailure) {
        const assignmentId = yield* decodeDatabaseId(input.assignmentId)

        yield* sql.withTransaction(
          Effect.gen(function* () {
            const context = yield* requireAssignmentContext(
              "recordWorkerFailure",
              assignmentId
            )
            const rows = yield* sql`
              UPDATE assignments
              SET
                delivery_error = ${`${input.operation}: ${input.message}`},
                delivery_failed_at = NOW()
              WHERE id = ${assignmentId}::bigint
              RETURNING id
            `
            if (rows.length === 0) {
              return yield* new SchedulerStoreError({
                operation: "recordWorkerFailure",
                message: `Assignment ${assignmentId} does not exist`
              })
            }

            if (context.agent_session_id !== null) {
              const sequence = yield* lockSession(
                "recordWorkerFailure",
                context.agent_session_id
              )
              yield* appendSessionLog({
                sessionId: context.agent_session_id,
                sequence,
                entryId: `worker-failure-${assignmentId}-${sequence}`,
                entryType: "custom",
                customType: "dstag.worker.failure",
                content: `${input.operation}: ${input.message}`,
                data: {
                  operation: input.operation,
                  message: input.message
                }
              })
            }
          })
        )
      },
      Effect.mapError(toStoreError("recordWorkerFailure"))
    )

    return AssignmentStore.of({
      listActive,
      markStarted,
      markInputsDelivered,
      recordObservation,
      recordWorkerFailure
    })
  })
)
