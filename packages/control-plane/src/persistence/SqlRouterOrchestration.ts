import { Effect, Layer, Result, Schema } from "effect"
import { SqlClient } from "effect/sql"
import {
  RouterOrchestration,
  RouterOrchestrationError,
  type RouterEvalDecideInput,
  type RouterEvalInput,
  type RouterEvalReadInput,
  type RouterReadInput,
  type RouterReplyInput,
  type RouterRouteDecisionInput,
  type RouterRouteInput,
  type RouterRouteItemResult,
  type RouterThreadUnsubscribeInput,
  type RouterTicketCard,
  type RouterTicketNoteInput,
  type RouterTicketOperationResult,
  type RouterTicketRequestStatusInput,
  type RouterTicketRetryInput,
  type RouterTriggerCard,
  type RouterTriggerRequeueInput
} from "../domain/RouterOrchestration.js"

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

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const orchestrationError = (operation: string) => (cause: unknown) =>
  cause instanceof RouterOrchestrationError
    ? cause
    : new RouterOrchestrationError({
        operation,
        message: errorMessage(cause),
        cause
      })

const fail = (operation: string, message: string) =>
  new RouterOrchestrationError({ operation, message })

const iso = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "string") return value
  return new Date().toISOString()
}

const positiveInt = (
  value: number | undefined,
  fallback: number,
  maximum: number
) => {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(maximum, Math.floor(value)))
}

const offsetOf = (value: number | undefined) =>
  value === undefined || !Number.isFinite(value)
    ? 0
    : Math.max(0, Math.floor(value))

const textPage = (
  text: string,
  offset: number | undefined,
  limit: number | undefined
) => {
  const start = offsetOf(offset)
  const size = positiveInt(limit, 4000, 8000)
  const page = text.slice(start, start + size)
  const next = start + size
  return {
    text: page,
    offset: start,
    next_offset: next < text.length ? next : null
  }
}

const preview = (text: string) => text.replace(/\s+/g, " ").slice(0, 160)

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" })

const wordCount = (text: string) => {
  let count = 0
  for (const segment of wordSegmenter.segment(text)) {
    if (segment.isWordLike) count += 1
  }
  return count
}

interface TicketRow {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly outcome: string | null
  readonly end_reason: string | null
  readonly origin_thread_id: string
  readonly origin_trigger_id: string | null
  readonly created_at: Date | string
  readonly updated_at: Date | string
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

interface ActiveEvalRow {
  readonly eval_id: string
  readonly thread_id: string
  readonly router_session_id: string
  readonly primary_trigger_id: string | null
  readonly strength: "explicit" | "inferred"
  readonly actor: string | null
  readonly basis: Record<string, unknown>
  readonly policy_version: string
  readonly started_at: Date | string
}

const ticketCard = (row: TicketRow): RouterTicketCard => ({
  ticket_id: row.id,
  title: row.title,
  status: row.status,
  outcome: row.outcome,
  origin_thread_id: row.origin_thread_id,
  origin_trigger_id: row.origin_trigger_id,
  created_at: iso(row.created_at),
  updated_at: iso(row.updated_at),
  end_reason: row.end_reason
})

const triggerCard = (row: TriggerRow): RouterTriggerCard => ({
  trigger_id: row.id,
  thread_id: row.thread_id,
  source_id: row.source_id,
  actor: row.actor,
  human: row.is_human,
  addressed: row.addressed,
  at: iso(row.occurred_at),
  preview: preview(row.content_snapshot),
  chars: row.content_snapshot.length
})

/** SQL implementation of the prototype-aligned Router orchestration operations. */
export const SqlRouterOrchestration: Layer.Layer<
  RouterOrchestration,
  never,
  SqlClient.SqlClient
> = Layer.effect(
  RouterOrchestration,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    const requireRouterSession = (
      operation: string,
      channelId: string,
      routerSessionId: string
    ) =>
      Effect.gen(function* () {
        const rows = yield* sql<{ readonly id: string }>`
          SELECT id::text AS id
          FROM agent_sessions
          WHERE id = ${routerSessionId}::bigint
            AND channel_id = ${channelId}::bigint
            AND role = 'router'
            AND status IN ('idle', 'running', 'waiting')
          LIMIT 1
        `
        if (rows[0] === undefined) {
          return yield* fail(
            operation,
            `Router session ${routerSessionId} is not active in channel ${channelId}`
          )
        }
      })

    const queryTicket = (channelId: string, ticketId: string) =>
      sql<TicketRow>`
        SELECT
          id::text AS id,
          title,
          status,
          outcome,
          end_reason,
          origin_thread_id::text AS origin_thread_id,
          origin_trigger_id::text AS origin_trigger_id,
          created_at,
          updated_at
        FROM tickets
        WHERE id = ${ticketId}::bigint
          AND channel_id = ${channelId}::bigint
        LIMIT 1
      `.pipe(Effect.map((rows) => rows[0]))

    const queryActiveEval = (
      channelId: string,
      routerSessionId: string,
      triggerId: string
    ) =>
      sql<ActiveEvalRow>`
        SELECT
          e.id::text AS eval_id,
          e.thread_id::text AS thread_id,
          e.router_session_id::text AS router_session_id,
          e.primary_trigger_id::text AS primary_trigger_id,
          e.strength,
          e.actor,
          e.basis,
          e.policy_version,
          e.started_at
        FROM evals e
        JOIN eval_triggers et ON et.eval_id = e.id AND et.requeued_at IS NULL
        JOIN threads th ON th.id = e.thread_id
        JOIN sources s ON s.id = th.source_id
        WHERE et.trigger_id = ${triggerId}::bigint
          AND e.status = 'active'
          AND e.router_session_id = ${routerSessionId}::bigint
          AND s.channel_id = ${channelId}::bigint
        ORDER BY e.id DESC
        LIMIT 1
        FOR UPDATE OF e
      `.pipe(Effect.map((rows) => rows[0]))

    const requireActiveEval = (
      operation: string,
      channelId: string,
      routerSessionId: string,
      triggerId: string
    ) =>
      Effect.gen(function* () {
        const evaluation = yield* queryActiveEval(
          channelId,
          routerSessionId,
          triggerId
        )
        if (evaluation === undefined) {
          return yield* fail(
            operation,
            "No assessment is in progress for this trigger; it was already decided, timed out, or never reached assessment"
          )
        }
        return evaluation
      })

    const queryEvalTriggers = (evalId: string) =>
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
        FROM eval_triggers et
        JOIN triggers tr ON tr.id = et.trigger_id
        JOIN trigger_threads tt ON tt.trigger_id = tr.id AND tt.is_primary
        WHERE et.eval_id = ${evalId}::bigint
          AND et.requeued_at IS NULL
        ORDER BY tr.occurred_at, tr.id
      `

    const insertDecision = (input: {
      readonly evalId: string
      readonly threadId: string
      readonly kind: string
      readonly strength: string
      readonly policyVersion: string
      readonly reason: unknown
      readonly audit: unknown
    }) =>
      sql<{ readonly id: string }>`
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
          ${input.evalId}::bigint,
          ${input.threadId}::bigint,
          ${input.kind},
          ${input.strength},
          ${input.policyVersion},
          ${jsonText(input.reason)}::jsonb,
          ${jsonText(input.audit)}::jsonb,
          clock_timestamp()
        )
        RETURNING id::text AS id
      `.pipe(Effect.map((rows) => rows[0]!))

    const appendAcknowledgement = (input: {
      readonly threadId: string
      readonly ticketId: string
      readonly routerSessionId: string
      readonly triggerId: string
      readonly decisionId: string
      readonly text: string
    }) =>
      sql`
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
          ${input.threadId}::bigint,
          ${input.ticketId}::bigint,
          ${input.routerSessionId}::bigint,
          ${input.triggerId}::bigint,
          'acknowledgement',
          ${input.text},
          ${jsonText({ transport: "dschat", decisionId: input.decisionId, ticketId: input.ticketId })}::jsonb,
          'sent',
          NOW()
        )
      `

    const appendNoteInput = (input: {
      readonly ticketId: string
      readonly text: string
      readonly context: boolean
      readonly payload?: unknown
    }) =>
      sql<{ readonly id: string }>`
        INSERT INTO inputs (
          ticket_id,
          kind,
          trigger_id,
          payload,
          note,
          is_human,
          is_context
        ) VALUES (
          ${input.ticketId}::bigint,
          'note',
          NULL,
          ${jsonText(input.payload ?? { text: input.text })}::jsonb,
          ${input.text},
          FALSE,
          ${input.context}
        )
        RETURNING id::text AS id
      `.pipe(Effect.map((rows) => rows[0]!))

    const acceptEffects = (input: {
      readonly channelId: string
      readonly routerSessionId: string
      readonly evaluation: ActiveEvalRow
      readonly decisionId: string
      readonly title: string
      readonly scope: string
      readonly worktreeName?: string
      readonly acknowledgement?: string
      readonly note?: string
      readonly audit: unknown
    }) =>
      Effect.gen(function* () {
        const triggers = yield* queryEvalTriggers(input.evaluation.eval_id)
        const triggerIds = triggers.map((trigger) => trigger.id)
        const primaryTriggerId =
          input.evaluation.primary_trigger_id ?? triggers.at(-1)?.id
        if (primaryTriggerId === undefined) {
          return yield* fail(
            "acceptEffects",
            `Eval ${input.evaluation.eval_id} has no triggers`
          )
        }
        const mandateRows = yield* sql<{ readonly id: string }>`
          INSERT INTO mandates (
            decision_id,
            policy_version,
            strength,
            scope,
            actor,
            basis
          ) VALUES (
            ${input.decisionId}::bigint,
            ${input.evaluation.policy_version},
            ${input.evaluation.strength},
            ${input.scope},
            ${input.evaluation.actor},
            ${jsonText({
              ...input.evaluation.basis,
              inputTriggerIds: triggerIds,
              threadId: input.evaluation.thread_id,
              ...(input.worktreeName === undefined
                ? {}
                : { worktreeName: input.worktreeName }),
              ...(input.audit === undefined ? {} : { audit: input.audit })
            })}::jsonb
          )
          RETURNING id::text AS id
        `
        const mandateId = mandateRows[0]!.id
        const ticketRows = yield* sql<{ readonly id: string }>`
          INSERT INTO tickets (
            channel_id,
            decision_id,
            mandate_id,
            origin_thread_id,
            origin_trigger_id,
            alias,
            title
          ) VALUES (
            ${input.channelId}::bigint,
            ${input.decisionId}::bigint,
            ${mandateId}::bigint,
            ${input.evaluation.thread_id}::bigint,
            ${primaryTriggerId}::bigint,
            ${`ticket-decision-${input.decisionId}`},
            ${input.title}
          )
          RETURNING id::text AS id
        `
        const ticketId = ticketRows[0]!.id
        const assignmentRows = yield* sql<{ readonly id: string }>`
          INSERT INTO assignments (ticket_id, alias)
          VALUES (${ticketId}::bigint, ${`assignment-ticket-${ticketId}`})
          RETURNING id::text AS id
        `
        const assignmentId = assignmentRows[0]!.id

        yield* sql`
          INSERT INTO thread_subscriptions (thread_id, ticket_id, is_context)
          SELECT DISTINCT tt.thread_id, ${ticketId}::bigint, FALSE
          FROM eval_triggers et
          JOIN trigger_threads tt ON tt.trigger_id = et.trigger_id
          WHERE et.eval_id = ${input.evaluation.eval_id}::bigint
            AND et.requeued_at IS NULL
          ON CONFLICT (thread_id, ticket_id) DO UPDATE
          SET dropped_at = NULL, drop_reason = NULL, is_context = FALSE
        `

        for (const trigger of triggers) {
          yield* sql`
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
              ${trigger.id}::bigint,
              ${jsonText({
                mandateScope: input.scope,
                threadId: trigger.thread_id,
                sourceId: trigger.source_id,
                occurredAt: iso(trigger.occurred_at),
                batchTriggerIds: triggerIds,
                ...(input.worktreeName === undefined
                  ? {}
                  : { worktreeName: input.worktreeName })
              })}::jsonb,
              ${input.note ?? null},
              ${trigger.is_human},
              FALSE
            )
          `
        }

        if (
          input.acknowledgement !== undefined &&
          input.acknowledgement.trim() !== ""
        ) {
          yield* appendAcknowledgement({
            threadId: input.evaluation.thread_id,
            ticketId,
            routerSessionId: input.routerSessionId,
            triggerId: primaryTriggerId,
            decisionId: input.decisionId,
            text: input.acknowledgement
          })
        }
        return { ticketId, assignmentId }
      })

    const attachEffects = (input: {
      readonly channelId: string
      readonly evaluation: ActiveEvalRow
      readonly ticketId: string
      readonly note?: string
    }) =>
      Effect.gen(function* () {
        const ticket = yield* queryTicket(input.channelId, input.ticketId)
        if (ticket === undefined) {
          return yield* fail("attach", `Unknown ticket ${input.ticketId}`)
        }
        if (ticket.status !== "open") {
          return yield* fail("attach", `Ticket ${input.ticketId} has ended`)
        }
        const triggers = yield* queryEvalTriggers(input.evaluation.eval_id)
        yield* sql`
          INSERT INTO thread_subscriptions (thread_id, ticket_id, is_context)
          SELECT DISTINCT tt.thread_id, ${input.ticketId}::bigint, FALSE
          FROM eval_triggers et
          JOIN trigger_threads tt ON tt.trigger_id = et.trigger_id
          WHERE et.eval_id = ${input.evaluation.eval_id}::bigint
            AND et.requeued_at IS NULL
          ON CONFLICT (thread_id, ticket_id) DO UPDATE
          SET dropped_at = NULL, drop_reason = NULL, is_context = FALSE
        `
        for (const trigger of triggers) {
          const existing = yield* sql<{ readonly id: string }>`
            SELECT id::text AS id
            FROM inputs
            WHERE ticket_id = ${input.ticketId}::bigint
              AND trigger_id = ${trigger.id}::bigint
              AND kind = 'trigger'
            LIMIT 1
          `
          if (existing.length === 0) {
            yield* sql`
              INSERT INTO inputs (
                ticket_id,
                kind,
                trigger_id,
                payload,
                note,
                is_human,
                is_context
              ) VALUES (
                ${input.ticketId}::bigint,
                'trigger',
                ${trigger.id}::bigint,
                ${jsonText({
                  attached: true,
                  threadId: trigger.thread_id,
                  sourceId: trigger.source_id,
                  occurredAt: iso(trigger.occurred_at)
                })}::jsonb,
                ${input.note ?? null},
                ${trigger.is_human},
                FALSE
              )
            `
          } else if (input.note !== undefined) {
            yield* appendNoteInput({
              ticketId: input.ticketId,
              text: input.note,
              context: true,
              payload: { text: input.note, attachedTriggerId: trigger.id }
            })
          }
        }
      })

    const recordDecision = (input: {
      readonly operation: string
      readonly channelId: string
      readonly routerSessionId: string
      readonly evaluation: ActiveEvalRow
      readonly kind: "accept" | "attach" | "ignore" | "stop" | "unavailable"
      readonly reason: unknown
      readonly audit?: unknown
      readonly ticketId?: string
      readonly title?: string
      readonly scope?: string
      readonly worktreeName?: string
      readonly acknowledgement?: string
      readonly note?: string
    }) =>
      Effect.gen(function* () {
        const decision = yield* insertDecision({
          evalId: input.evaluation.eval_id,
          threadId: input.evaluation.thread_id,
          kind: input.kind,
          strength: input.evaluation.strength,
          policyVersion: input.evaluation.policy_version,
          reason: input.reason,
          audit: input.audit ?? {}
        })
        yield* sql`
          UPDATE evals
          SET status = 'decided', completed_at = clock_timestamp()
          WHERE id = ${input.evaluation.eval_id}::bigint
            AND status = 'active'
        `
        let ticketId: string | undefined
        let assignmentId: string | undefined
        if (input.kind === "accept") {
          const accepted = yield* acceptEffects({
            channelId: input.channelId,
            routerSessionId: input.routerSessionId,
            evaluation: input.evaluation,
            decisionId: decision.id,
            title: input.title!,
            scope: input.scope!,
            worktreeName: input.worktreeName,
            acknowledgement: input.acknowledgement,
            note: input.note,
            audit: input.audit
          })
          ticketId = accepted.ticketId
          assignmentId = accepted.assignmentId
        } else if (input.kind === "attach") {
          yield* attachEffects({
            channelId: input.channelId,
            evaluation: input.evaluation,
            ticketId: input.ticketId!,
            note: input.note
          })
          ticketId = input.ticketId
        } else if (input.kind === "stop") {
          const updated = yield* sql`
            UPDATE tickets
            SET
              status = 'ended',
              ended_at = NOW(),
              ended_by = 'human',
              outcome = 'stopped',
              end_reason = ${typeof input.reason === "string" ? input.reason : null},
              updated_at = NOW()
            WHERE id = ${input.ticketId!}::bigint
              AND channel_id = ${input.channelId}::bigint
              AND status = 'open'
            RETURNING id::text AS id
          `
          if (updated.length === 0) {
            return yield* fail(
              input.operation,
              `Ticket ${input.ticketId} is not an open ticket`
            )
          }
          yield* sql`
            UPDATE assignments
            SET state = 'ended', ended_at = NOW(), ended_reason = 'ticket_stopped'
            WHERE ticket_id = ${input.ticketId!}::bigint
              AND state IN ('pending', 'running')
          `
          ticketId = input.ticketId
        }
        return { decisionId: decision.id, ticketId, assignmentId }
      })

    const validateRouteItem = (
      item: RouterRouteDecisionInput
    ): string | undefined => {
      if (!/^[1-9]\d*$/.test(item.trigger_id))
        return "trigger_id must be a database trigger id"
      if (item.kind === "accept") {
        if (!item.title?.trim()) return "accept needs title"
        if (item.title.length > 200) return "title: at most 200 characters"
        if (!item.worktree_name?.trim()) return "accept needs worktree_name"
        if (
          !/^[a-z]+(?:-[a-z0-9]+){0,3}$/.test(item.worktree_name) ||
          item.worktree_name.length > 32
        ) {
          return "worktree_name: use 1–4 short English words in lowercase kebab-case, at most 32 characters"
        }
        if (!item.acknowledgement?.trim()) return "accept needs acknowledgement"
        if (wordCount(item.acknowledgement) > 100) {
          return "acknowledgement: an acknowledgement has at most 100 words (Chinese uses word segmentation); write one short sentence"
        }
      }
      if (item.note !== undefined && wordCount(item.note) > 30) {
        return "note: routing note must not exceed 30 words (Chinese uses word segmentation). Shorten it; do not split it across deliveries"
      }
      if (
        (item.kind === "attach" || item.kind === "stop") &&
        !item.ticket_id?.trim()
      ) {
        return `${item.kind} needs ticket_id`
      }
      if (item.kind === "ignore" && !item.reason?.trim())
        return "ignore needs reason"
      if (item.reason !== undefined && item.reason.length > 500)
        return "reason: at most 500 characters"
      return undefined
    }

    const routeOne = (
      context: Pick<RouterRouteInput, "channelId" | "routerSessionId">,
      item: RouterRouteDecisionInput
    ): Effect.Effect<RouterRouteItemResult, RouterOrchestrationError> =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const operation = `route.${item.kind}`
            const evaluation = yield* requireActiveEval(
              operation,
              context.channelId,
              context.routerSessionId,
              item.trigger_id
            )
            if (item.kind !== "ignore" && evaluation.strength !== "explicit") {
              return yield* fail(
                operation,
                "An accept, attach or stop through orchestrator_route is for explicit requests; assess proactive candidates with orchestrator_eval and orchestrator_eval_decide"
              )
            }
            const recorded = yield* recordDecision({
              operation,
              channelId: context.channelId,
              routerSessionId: context.routerSessionId,
              evaluation,
              kind: item.kind,
              reason:
                item.reason ??
                (item.kind === "accept" ? ["explicitRouted"] : []),
              audit: { contract: "orchestrator_route/v1", item },
              ticketId: item.ticket_id,
              title: item.title,
              scope: item.title,
              worktreeName: item.worktree_name,
              acknowledgement: item.acknowledgement,
              note: item.note
            })
            const ticket =
              recorded.ticketId === undefined
                ? undefined
                : yield* queryTicket(context.channelId, recorded.ticketId)
            return {
              trigger_id: item.trigger_id,
              kind: item.kind,
              decision: item.kind,
              reason:
                item.kind === "accept"
                  ? "Accepted"
                  : item.kind === "attach"
                    ? "Attached: the ticket follows the trigger's thread and receives the trigger"
                    : item.kind === "stop"
                      ? "Stopped"
                      : (item.reason ?? "Ignored"),
              ...(ticket === undefined
                ? {}
                : { ticket: ticketCard(ticket), ticket_id: ticket.id })
            } satisfies RouterRouteItemResult
          })
        )
        .pipe(Effect.mapError(orchestrationError(`route.${item.kind}`)))

    const readOperation = (input: RouterReadInput) =>
      Effect.gen(function* () {
        yield* requireRouterSession(
          "read",
          input.channelId,
          input.routerSessionId
        )
        const offset = offsetOf(input.offset)
        const limit = positiveInt(input.limit, 20, 50)
        const resource = input.resource

        if (resource === "tickets") {
          const rows = yield* sql<TicketRow>`
            SELECT id::text AS id, title, status, outcome, end_reason,
              origin_thread_id::text AS origin_thread_id,
              origin_trigger_id::text AS origin_trigger_id,
              created_at, updated_at
            FROM tickets
            WHERE channel_id = ${input.channelId}::bigint
            ORDER BY updated_at DESC, id DESC
            OFFSET ${offset}
            LIMIT ${limit + 1}
          `
          const items = rows.slice(0, limit).map(ticketCard)
          return {
            items,
            next_offset: rows.length > limit ? offset + limit : null
          }
        }

        if (resource === "triggers") {
          const rows = yield* sql<TriggerRow>`
            SELECT tr.id::text AS id, tt.thread_id::text AS thread_id, tr.source_id::text AS source_id,
              tr.actor, tr.is_human, tr.addressed, tr.occurred_at, tr.content_snapshot, tr.url
            FROM triggers tr
            JOIN sources s ON s.id = tr.source_id
            JOIN trigger_threads tt ON tt.trigger_id = tr.id AND tt.is_primary
            WHERE s.channel_id = ${input.channelId}::bigint
            ORDER BY tr.occurred_at DESC, tr.id DESC
            OFFSET ${offset}
            LIMIT ${limit + 1}
          `
          return {
            items: rows.slice(0, limit).map(triggerCard),
            next_offset: rows.length > limit ? offset + limit : null
          }
        }

        if (resource === "threads") {
          const rows = yield* sql<{
            readonly id: string
            readonly alias: string
            readonly external_key: string
            readonly summary: string | null
            readonly last_trigger_at: Date | string | null
          }>`
            SELECT th.id::text AS id, th.alias, th.external_key, th.summary, th.last_trigger_at
            FROM threads th
            JOIN sources s ON s.id = th.source_id
            WHERE s.channel_id = ${input.channelId}::bigint
            ORDER BY th.last_trigger_at DESC NULLS LAST, th.id DESC
            OFFSET ${offset}
            LIMIT ${limit + 1}
          `
          const items = rows.slice(0, limit).map((row) => ({
            thread_id: row.id,
            alias: row.alias,
            external_key: row.external_key,
            summary: row.summary,
            last_trigger_at:
              row.last_trigger_at === null ? null : iso(row.last_trigger_at),
            read: `thread/${row.id}`
          }))
          return {
            items,
            next_offset: rows.length > limit ? offset + limit : null
          }
        }

        if (resource.startsWith("thread/")) {
          const threadId = resource.slice("thread/".length)
          const triggers = yield* sql<TriggerRow>`
            SELECT tr.id::text AS id, tt.thread_id::text AS thread_id, tr.source_id::text AS source_id,
              tr.actor, tr.is_human, tr.addressed, tr.occurred_at, tr.content_snapshot, tr.url
            FROM trigger_threads tt
            JOIN triggers tr ON tr.id = tt.trigger_id
            JOIN threads th ON th.id = tt.thread_id
            JOIN sources s ON s.id = th.source_id
            WHERE tt.thread_id = ${threadId}::bigint
              AND s.channel_id = ${input.channelId}::bigint
            ORDER BY tr.occurred_at DESC, tr.id DESC
            OFFSET ${offset}
            LIMIT ${limit + 1}
          `
          const tickets = yield* sql<TicketRow>`
            SELECT t.id::text AS id, t.title, t.status, t.outcome, t.end_reason,
              t.origin_thread_id::text AS origin_thread_id,
              t.origin_trigger_id::text AS origin_trigger_id,
              t.created_at, t.updated_at
            FROM thread_subscriptions ts
            JOIN tickets t ON t.id = ts.ticket_id
            WHERE ts.thread_id = ${threadId}::bigint
              AND t.channel_id = ${input.channelId}::bigint
              AND ts.dropped_at IS NULL
            ORDER BY t.updated_at DESC
          `
          return {
            thread_id: threadId,
            tickets: tickets.map(ticketCard),
            items: triggers.slice(0, limit).map(triggerCard),
            next_offset: triggers.length > limit ? offset + limit : null
          }
        }

        if (resource === "decisions") {
          const rows = yield* sql<{
            readonly id: string
            readonly eval_id: string
            readonly thread_id: string
            readonly kind: string
            readonly strength: string
            readonly reason: unknown
            readonly decided_at: Date | string
          }>`
            SELECT d.id::text AS id, d.eval_id::text AS eval_id, d.thread_id::text AS thread_id,
              d.kind, d.strength, d.reason, d.decided_at
            FROM decisions d
            JOIN threads th ON th.id = d.thread_id
            JOIN sources s ON s.id = th.source_id
            WHERE s.channel_id = ${input.channelId}::bigint
            ORDER BY d.decided_at DESC, d.id DESC
            OFFSET ${offset}
            LIMIT ${limit + 1}
          `
          const items = rows.slice(0, limit).map((row) => ({
            ...row,
            decided_at: iso(row.decided_at),
            read: `decision/${row.id}`
          }))
          return {
            items,
            next_offset: rows.length > limit ? offset + limit : null
          }
        }

        if (resource.startsWith("decision/")) {
          const decisionId = resource.slice("decision/".length)
          const rows = yield* sql<{
            readonly id: string
            readonly eval_id: string
            readonly thread_id: string
            readonly kind: string
            readonly strength: string
            readonly policy_version: string
            readonly reason: unknown
            readonly audit: unknown
            readonly decided_at: Date | string
          }>`
            SELECT d.id::text AS id, d.eval_id::text AS eval_id, d.thread_id::text AS thread_id,
              d.kind, d.strength, d.policy_version, d.reason, d.audit, d.decided_at
            FROM decisions d
            JOIN threads th ON th.id = d.thread_id
            JOIN sources s ON s.id = th.source_id
            WHERE d.id = ${decisionId}::bigint
              AND s.channel_id = ${input.channelId}::bigint
            LIMIT 1
          `
          if (rows[0] === undefined)
            return yield* fail("read", "Unknown decision")
          return { ...rows[0], decided_at: iso(rows[0].decided_at) }
        }

        if (resource.startsWith("trigger/")) {
          const triggerId = resource.slice("trigger/".length)
          const rows = yield* sql<TriggerRow>`
            SELECT tr.id::text AS id, tt.thread_id::text AS thread_id, tr.source_id::text AS source_id,
              tr.actor, tr.is_human, tr.addressed, tr.occurred_at, tr.content_snapshot, tr.url
            FROM triggers tr
            JOIN sources s ON s.id = tr.source_id
            JOIN trigger_threads tt ON tt.trigger_id = tr.id AND tt.is_primary
            WHERE tr.id = ${triggerId}::bigint
              AND s.channel_id = ${input.channelId}::bigint
            LIMIT 1
          `
          if (rows[0] === undefined)
            return yield* fail("read", "Unknown trigger")
          const row = rows[0]
          return {
            ...triggerCard(row),
            source_url: row.url ?? undefined,
            ...textPage(row.content_snapshot, input.offset, input.limit)
          }
        }

        if (resource.startsWith("ticket/")) {
          const parts = resource.slice("ticket/".length).split("/")
          const ticketId = parts[0]!
          const section = parts[1]
          const ticket = yield* queryTicket(input.channelId, ticketId)
          if (ticket === undefined) return yield* fail("read", "Unknown ticket")
          if (section === undefined) {
            const assignments = yield* sql<{
              readonly id: string
              readonly state: string
              readonly report_state: string | null
              readonly report_summary: string | null
              readonly created_at: Date | string
              readonly ended_at: Date | string | null
            }>`
              SELECT id::text AS id, state, report_state, report_summary, created_at, ended_at
              FROM assignments
              WHERE ticket_id = ${ticketId}::bigint
              ORDER BY created_at DESC, id DESC
              LIMIT 10
            `
            const inputs = yield* sql<{
              readonly id: string
              readonly kind: string
              readonly trigger_id: string | null
              readonly note: string | null
              readonly is_human: boolean
              readonly is_context: boolean
              readonly created_at: Date | string
            }>`
              SELECT id::text AS id, kind, trigger_id::text AS trigger_id, note, is_human, is_context, created_at
              FROM inputs
              WHERE ticket_id = ${ticketId}::bigint
              ORDER BY created_at DESC, id DESC
              LIMIT 20
            `
            const mandate = yield* sql<{ readonly scope: string }>`
              SELECT m.scope
              FROM tickets t
              JOIN mandates m ON m.id = t.mandate_id
              WHERE t.id = ${ticketId}::bigint
              LIMIT 1
            `
            return {
              ...ticketCard(ticket),
              mandate_scope: mandate[0]?.scope ?? "",
              assignments: assignments.map((row) => ({
                ...row,
                created_at: iso(row.created_at),
                ended_at: row.ended_at === null ? null : iso(row.ended_at)
              })),
              inputs: inputs.map((row) => ({
                ...row,
                created_at: iso(row.created_at)
              }))
            }
          }
          if (section === "result") {
            const rows = yield* sql<{ readonly report_summary: string | null }>`
              SELECT report_summary
              FROM assignments
              WHERE ticket_id = ${ticketId}::bigint
                AND report_summary IS NOT NULL
              ORDER BY COALESCE(reported_at, updated_at, created_at) DESC
              LIMIT 1
            `
            return textPage(
              rows[0]?.report_summary ?? "",
              input.offset,
              input.limit
            )
          }
          if (section === "assignments" || section === "inputs") {
            const table = section === "assignments" ? "assignments" : "inputs"
            const rows = yield* sql<Record<string, unknown>>`
              SELECT * FROM ${sql.unsafe(table)}
              WHERE ticket_id = ${ticketId}::bigint
              ORDER BY created_at DESC, id DESC
              OFFSET ${offset}
              LIMIT ${limit + 1}
            `
            return {
              items: rows.slice(0, limit),
              next_offset: rows.length > limit ? offset + limit : null
            }
          }
        }

        return yield* fail("read", "Unknown context resource")
      }).pipe(Effect.mapError(orchestrationError("read")))

    const evalOperation = (input: RouterEvalInput) =>
      Effect.gen(function* () {
        yield* requireRouterSession(
          "eval",
          input.channelId,
          input.routerSessionId
        )
        const evaluation = yield* sql.withTransaction(
          requireActiveEval(
            "eval",
            input.channelId,
            input.routerSessionId,
            input.trigger_id
          )
        )
        if (evaluation.strength === "explicit") {
          return yield* fail(
            "eval",
            "This is an explicit request, which is routed instead of assessed: use orchestrator_route with its trigger_id and kind accept, attach, stop or ignore"
          )
        }
        const triggers = yield* queryEvalTriggers(evaluation.eval_id)
        const primary =
          triggers.find((trigger) => trigger.id === input.trigger_id) ??
          triggers.at(-1)
        if (primary === undefined)
          return yield* fail(
            "eval",
            `Eval ${evaluation.eval_id} has no triggers`
          )
        const tickets = yield* sql<TicketRow>`
          SELECT t.id::text AS id, t.title, t.status, t.outcome, t.end_reason,
            t.origin_thread_id::text AS origin_thread_id,
            t.origin_trigger_id::text AS origin_trigger_id,
            t.created_at, t.updated_at
          FROM thread_subscriptions ts
          JOIN tickets t ON t.id = ts.ticket_id
          WHERE ts.thread_id = ${evaluation.thread_id}::bigint
            AND ts.dropped_at IS NULL
          ORDER BY CASE WHEN t.status = 'open' THEN 0 ELSE 1 END, t.updated_at DESC
        `
        const batch = triggers
          .filter((trigger) => trigger.id !== primary.id)
          .map(triggerCard)
        return {
          trigger_id: primary.id,
          eval_id: evaluation.eval_id,
          strength: evaluation.strength,
          mode: "auto" as const,
          source: {
            source_id: primary.source_id,
            actor: primary.actor,
            thread: evaluation.thread_id,
            ...(primary.url === null ? {} : { url: primary.url })
          },
          text: primary.content_snapshot.slice(0, 4000),
          ...(primary.content_snapshot.length > 4000
            ? { chars: primary.content_snapshot.length }
            : {}),
          ...(batch.length === 0 ? {} : { batch }),
          ...(tickets.length === 0
            ? {}
            : { related_tickets: tickets.map(ticketCard) }),
          policy_version: evaluation.policy_version,
          thread: {
            complete: true,
            messages: triggers.map((trigger) => ({
              ...triggerCard(trigger),
              text: trigger.content_snapshot.slice(0, 400)
            }))
          }
        }
      }).pipe(Effect.mapError(orchestrationError("eval")))

    const evalReadOperation = (input: RouterEvalReadInput) =>
      Effect.gen(function* () {
        yield* requireRouterSession(
          "evalRead",
          input.channelId,
          input.routerSessionId
        )
        const evaluation = yield* sql.withTransaction(
          requireActiveEval(
            "evalRead",
            input.channelId,
            input.routerSessionId,
            input.trigger_id
          )
        )
        if (
          input.resource === "file" ||
          input.resource === "directory" ||
          input.resource === "image"
        ) {
          return yield* fail(
            "evalRead",
            "This Source gives no repository or image context"
          )
        }
        if (input.resource === "root" || input.resource === "parent") {
          return yield* fail(
            "evalRead",
            "This Source gives no root or parent message context"
          )
        }
        if (input.resource === "message") {
          const messageId = input.message_id ?? input.trigger_id
          const rows = yield* sql<TriggerRow>`
            SELECT tr.id::text AS id, tt.thread_id::text AS thread_id, tr.source_id::text AS source_id,
              tr.actor, tr.is_human, tr.addressed, tr.occurred_at, tr.content_snapshot, tr.url
            FROM eval_triggers et
            JOIN triggers tr ON tr.id = et.trigger_id
            JOIN trigger_threads tt ON tt.trigger_id = tr.id AND tt.is_primary
            WHERE et.eval_id = ${evaluation.eval_id}::bigint
              AND et.requeued_at IS NULL
              AND tr.id = ${messageId}::bigint
            LIMIT 1
          `
          if (rows[0] === undefined)
            return yield* fail("evalRead", "Unknown message reference")
          return {
            resource: "message",
            ...textPage(rows[0].content_snapshot, input.offset, undefined)
          }
        }
        const after = input.cursor === undefined ? "0" : input.cursor
        const rows = yield* sql<TriggerRow>`
          SELECT tr.id::text AS id, tt.thread_id::text AS thread_id, tr.source_id::text AS source_id,
            tr.actor, tr.is_human, tr.addressed, tr.occurred_at, tr.content_snapshot, tr.url
          FROM trigger_threads tt
          JOIN triggers tr ON tr.id = tt.trigger_id
          WHERE tt.thread_id = ${evaluation.thread_id}::bigint
            AND tr.id > ${after}::bigint
          ORDER BY tr.occurred_at, tr.id
          LIMIT 50
        `
        const body = JSON.stringify(
          {
            messages: rows.map((row) => ({
              ...triggerCard(row),
              text: row.content_snapshot
            })),
            next_cursor: rows.length === 50 ? rows.at(-1)!.id : null
          },
          null,
          2
        )
        return {
          resource: "thread",
          ...textPage(body, input.offset, undefined),
          ...(rows.length === 50 ? { next_cursor: rows.at(-1)!.id } : {})
        }
      }).pipe(Effect.mapError(orchestrationError("evalRead")))

    const evalDecideOperation = (input: RouterEvalDecideInput) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireRouterSession(
              "evalDecide",
              input.channelId,
              input.routerSessionId
            )
            const evaluation = yield* requireActiveEval(
              "evalDecide",
              input.channelId,
              input.routerSessionId,
              input.trigger_id
            )
            if (evaluation.strength === "explicit") {
              return yield* fail(
                "evalDecide",
                "This is an explicit request, which is routed instead of assessed: use orchestrator_route with its trigger_id and kind accept, attach, stop or ignore"
              )
            }
            const ruleIds = new Set(
              input.rule_assessments.map((assessment) => assessment.rule_id)
            )
            if (ruleIds.size !== input.rule_assessments.length) {
              return yield* fail("evalDecide", "Duplicate rule assessment IDs")
            }
            if (input.decision === "accept" && !input.worktree_name?.trim()) {
              return yield* fail(
                "evalDecide",
                "Accepted work requires a short English worktree_name"
              )
            }
            if (
              input.acknowledgement !== undefined &&
              wordCount(input.acknowledgement) > 100
            ) {
              return yield* fail(
                "evalDecide",
                "An acknowledgement has at most 100 words (Chinese uses word segmentation); write one short sentence"
              )
            }
            const recorded = yield* recordDecision({
              operation: "evalDecide",
              channelId: input.channelId,
              routerSessionId: input.routerSessionId,
              evaluation,
              kind: input.decision,
              reason: [input.reason],
              audit: {
                contract: "orchestrator_eval_decide/v1",
                rule_assessments: input.rule_assessments,
                direction: input.direction,
                intent_evidence: input.intent_evidence ?? null
              },
              title: input.title,
              scope: input.scope,
              worktreeName: input.worktree_name,
              acknowledgement: input.acknowledgement
            })
            return {
              state: input.decision,
              reason: input.reason,
              ...(recorded.ticketId === undefined
                ? {}
                : { ticket_id: recorded.ticketId })
            }
          })
        )
        .pipe(Effect.mapError(orchestrationError("evalDecide")))

    const ticketCardResult = (
      channelId: string,
      ticketId: string,
      reason: string,
      extra = {}
    ) =>
      queryTicket(channelId, ticketId).pipe(
        Effect.map(
          (ticket) =>
            ({
              reason,
              ticket_id: ticketId,
              ...(ticket === undefined ? {} : { ticket: ticketCard(ticket) }),
              ...extra
            }) satisfies RouterTicketOperationResult
        )
      )

    const ticketRetryOperation = (input: RouterTicketRetryInput) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireRouterSession(
              "ticketRetry",
              input.channelId,
              input.routerSessionId
            )
            const ticket = yield* queryTicket(input.channelId, input.ticket_id)
            if (ticket === undefined)
              return yield* fail("ticketRetry", "Unknown ticket")
            if (ticket.status !== "open")
              return yield* fail("ticketRetry", "Ticket is not open")
            const latest = yield* sql<{
              readonly id: string
              readonly state: string
              readonly report_state: string | null
              readonly delivery_error: string | null
            }>`
            SELECT id::text AS id, state, report_state, delivery_error
            FROM assignments
            WHERE ticket_id = ${input.ticket_id}::bigint
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            FOR UPDATE
          `
            const assignment = latest[0]
            const retryable =
              assignment !== undefined &&
              (assignment.report_state === "failed" ||
                assignment.report_state === "blocked" ||
                assignment.delivery_error !== null)
            if (!retryable)
              return yield* fail("ticketRetry", "Ticket is not retryable")
            yield* sql`
            UPDATE assignments
            SET state = 'ended', ended_at = NOW(), ended_reason = 'retried'
            WHERE id = ${assignment.id}::bigint
              AND state IN ('pending', 'running')
          `
            const inserted = yield* sql<{ readonly id: string }>`
            INSERT INTO assignments (ticket_id, alias)
            VALUES (${input.ticket_id}::bigint, ${`assignment-ticket-${input.ticket_id}-retry-${assignment.id}`})
            RETURNING id::text AS id
          `
            return yield* ticketCardResult(
              input.channelId,
              input.ticket_id,
              "Started a new assignment",
              {
                assignment_id: inserted[0]!.id
              }
            )
          })
        )
        .pipe(Effect.mapError(orchestrationError("ticketRetry")))

    const ticketRequestStatusOperation = (
      input: RouterTicketRequestStatusInput
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireRouterSession(
              "ticketRequestStatus",
              input.channelId,
              input.routerSessionId
            )
            const rows = yield* sql<{ readonly assignment_id: string }>`
            SELECT a.id::text AS assignment_id
            FROM assignments a
            JOIN tickets t ON t.id = a.ticket_id
            WHERE t.id = ${input.ticket_id}::bigint
              AND t.channel_id = ${input.channelId}::bigint
              AND t.status = 'open'
              AND a.state = 'running'
              AND a.report_state = 'waiting'
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1
          `
            if (rows[0] === undefined) {
              return yield* ticketCardResult(
                input.channelId,
                input.ticket_id,
                "The worker is not waiting; nothing was sent",
                { requested: false }
              )
            }
            const text =
              "Report the current ticket status with orchestrator_report. This is a status-only request: do not resume implementation or perform external actions."
            yield* sql`
            INSERT INTO inputs (ticket_id, kind, trigger_id, payload, note, is_human, is_context)
            VALUES (
              ${input.ticket_id}::bigint,
              'text',
              NULL,
              ${jsonText({ text, statusRequest: true })}::jsonb,
              ${text},
              FALSE,
              FALSE
            )
          `
            return yield* ticketCardResult(
              input.channelId,
              input.ticket_id,
              "Asked the worker for a status report",
              { requested: true }
            )
          })
        )
        .pipe(Effect.mapError(orchestrationError("ticketRequestStatus")))

    const ticketNoteOperation = (input: RouterTicketNoteInput) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireRouterSession(
              "ticketNote",
              input.channelId,
              input.routerSessionId
            )
            const ticket = yield* queryTicket(input.channelId, input.ticket_id)
            if (ticket === undefined)
              return yield* fail("ticketNote", "Unknown ticket")
            yield* appendNoteInput({
              ticketId: input.ticket_id,
              text: input.text,
              context: true
            })
            return yield* ticketCardResult(
              input.channelId,
              input.ticket_id,
              "Noted for the worker"
            )
          })
        )
        .pipe(Effect.mapError(orchestrationError("ticketNote")))

    const triggerRequeueOperation = (input: RouterTriggerRequeueInput) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireRouterSession(
              "triggerRequeue",
              input.channelId,
              input.routerSessionId
            )
            const triggerRows = yield* sql<{ readonly id: string }>`
            SELECT tr.id::text AS id
            FROM triggers tr
            JOIN sources s ON s.id = tr.source_id
            WHERE tr.id = ${input.trigger_id}::bigint
              AND s.channel_id = ${input.channelId}::bigint
            LIMIT 1
          `
            if (triggerRows[0] === undefined)
              return yield* fail("triggerRequeue", "Unknown trigger")
            const owners = yield* sql<{ readonly ticket_id: string }>`
            SELECT DISTINCT ticket_id::text AS ticket_id
            FROM inputs
            WHERE trigger_id = ${input.trigger_id}::bigint
              AND kind = 'trigger'
          `
            if (owners.length > 0) {
              return yield* fail(
                "triggerRequeue",
                `This message reached ticket ${owners.map((owner) => owner.ticket_id).join(", ")}: its worker decides whether it belongs there`
              )
            }
            const active = yield* sql<{ readonly eval_id: string }>`
            SELECT eval_id::text AS eval_id
            FROM eval_triggers et
            JOIN evals e ON e.id = et.eval_id
            WHERE et.trigger_id = ${input.trigger_id}::bigint
              AND et.requeued_at IS NULL
              AND e.status = 'active'
            LIMIT 1
          `
            if (active.length > 0) return { queued: false }
            yield* sql`
            UPDATE eval_triggers
            SET requeued_at = NOW()
            WHERE trigger_id = ${input.trigger_id}::bigint
              AND requeued_at IS NULL
          `
            return { queued: true }
          })
        )
        .pipe(Effect.mapError(orchestrationError("triggerRequeue")))

    const replyOperation = (input: RouterReplyInput) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireRouterSession(
              "reply",
              input.channelId,
              input.routerSessionId
            )
            if (input.purpose === "answer" && input.trigger_id === undefined) {
              return yield* fail("reply", "answer requires trigger_id")
            }
            if (
              (input.purpose === "result" || input.purpose === "attention") &&
              input.ticket_id === undefined
            ) {
              return yield* fail("reply", `${input.purpose} requires ticket_id`)
            }
            if (
              input.purpose === "attention" &&
              input.human_action === undefined
            ) {
              return yield* fail("reply", "attention requires human_action")
            }
            let threadId: string | undefined
            if (input.trigger_id !== undefined) {
              const rows = yield* sql<{ readonly thread_id: string }>`
              SELECT tt.thread_id::text AS thread_id
              FROM trigger_threads tt
              JOIN triggers tr ON tr.id = tt.trigger_id
              JOIN sources s ON s.id = tr.source_id
              WHERE tt.trigger_id = ${input.trigger_id}::bigint
                AND tt.is_primary
                AND s.channel_id = ${input.channelId}::bigint
              LIMIT 1
            `
              threadId = rows[0]?.thread_id
            }
            if (threadId === undefined && input.ticket_id !== undefined) {
              const ticket = yield* queryTicket(
                input.channelId,
                input.ticket_id
              )
              threadId = ticket?.origin_thread_id
            }
            if (threadId === undefined)
              return yield* fail("reply", "No reply destination is available")
            const inserted = yield* sql<{ readonly id: string }>`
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
              ${input.ticket_id ?? null}::bigint,
              ${input.routerSessionId}::bigint,
              ${input.trigger_id ?? null}::bigint,
              ${input.purpose === "attention" ? "notice" : "reply"},
              ${input.text},
              ${jsonText({
                transport: "dschat",
                purpose: input.purpose,
                ...(input.human_action === undefined
                  ? {}
                  : { humanAction: input.human_action })
              })}::jsonb,
              'sent',
              NOW()
            )
            RETURNING id::text AS id
          `
            return { status: "sent", outbox_message_id: inserted[0]!.id }
          })
        )
        .pipe(Effect.mapError(orchestrationError("reply")))

    const threadUnsubscribeOperation = (input: RouterThreadUnsubscribeInput) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireRouterSession(
              "threadUnsubscribe",
              input.channelId,
              input.routerSessionId
            )
            const threads = yield* sql<{ readonly id: string }>`
            SELECT th.id::text AS id
            FROM threads th
            JOIN sources s ON s.id = th.source_id
            WHERE s.channel_id = ${input.channelId}::bigint
              AND (
                th.id::text = ${input.thread}
                OR th.alias = ${input.thread}
                OR th.external_key = ${input.thread}
              )
            LIMIT 1
          `
            const thread = threads[0]
            if (thread === undefined)
              return yield* fail("threadUnsubscribe", "Unknown thread")
            const updated = yield* sql<{ readonly ticket_id: string }>`
            UPDATE thread_subscriptions
            SET dropped_at = NOW(), drop_reason = 'orchestrator_thread_unsubscribe'
            WHERE thread_id = ${thread.id}::bigint
              AND dropped_at IS NULL
            RETURNING ticket_id::text AS ticket_id
          `
            return { removed: updated.length > 0, thread: input.thread }
          })
        )
        .pipe(Effect.mapError(orchestrationError("threadUnsubscribe")))

    return RouterOrchestration.of({
      read: readOperation,
      route: (input) =>
        Effect.gen(function* () {
          yield* requireRouterSession(
            "route",
            input.channelId,
            input.routerSessionId
          )
          const results = yield* Effect.forEach(
            input.decisions,
            (item) => {
              const invalid = validateRouteItem(item)
              if (invalid !== undefined) {
                return Effect.succeed({
                  trigger_id: item.trigger_id,
                  kind: item.kind,
                  refused: invalid
                } satisfies RouterRouteItemResult)
              }
              return routeOne(input, item).pipe(
                Effect.catch((error) =>
                  Effect.succeed({
                    trigger_id: item.trigger_id,
                    kind: item.kind,
                    refused: error.message
                  } satisfies RouterRouteItemResult)
                )
              )
            },
            { concurrency: 1 }
          )
          return { results }
        }).pipe(Effect.mapError(orchestrationError("route"))),
      eval: evalOperation,
      evalRead: evalReadOperation,
      evalDecide: evalDecideOperation,
      ticketRetry: ticketRetryOperation,
      ticketRequestStatus: ticketRequestStatusOperation,
      ticketNote: ticketNoteOperation,
      triggerRequeue: triggerRequeueOperation,
      reply: replyOperation,
      threadUnsubscribe: threadUnsubscribeOperation
    })
  })
)
