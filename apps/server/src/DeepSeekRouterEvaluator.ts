import {
  createOrchestratorTools,
  createWebTools,
  piRouterAgentLayer,
  productionRouterModel,
  prototypeRouterSystemPrompt,
  RouterAgent,
  type RouterAgentEvent,
  type RouterOrchestrationClient,
  type RouterSessionBinding
} from "@dstag/router-agent"
import {
  RouterEvaluator,
  RouterEvaluatorError,
  RouterOrchestration,
  SqlRouterOrchestration,
  type EvaluateRouterThread,
  type RouterEvaluationInput,
  type RouterEvaluationSessionLog,
  type RouterThreadEvaluation
} from "@dstag/control-plane"
import { Effect, Layer, Result, Schema, Semaphore } from "effect"
import { SqlClient } from "effect/sql"
import { existsSync } from "node:fs"

const routerSnapshotKey = "router"

const RouterBindingSnapshot = Schema.Struct({
  type: Schema.Literal("pi-coding-agent"),
  id: Schema.String,
  channelId: Schema.String,
  runtimeSessionId: Schema.String,
  journalFilePath: Schema.String,
  modelProvider: Schema.String,
  modelId: Schema.String,
  thinkingLevel: Schema.String,
  systemPrompt: Schema.optionalKey(Schema.String),
  eventCursor: Schema.optionalKey(Schema.Int)
})
type RouterBindingSnapshot = typeof RouterBindingSnapshot.Type

const decodeSnapshot = Schema.decodeUnknownResult(RouterBindingSnapshot)

const evaluatorError = (operation: string) => (cause: unknown) =>
  new RouterEvaluatorError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

interface ActiveEvaluationSession {
  binding: RouterSessionBinding
  eventCursor: number
  systemPrompt: string
}

const preview = (text: string): string =>
  text.replace(/\s+/g, " ").slice(0, 160)

const cappedTriggerText = (trigger: RouterEvaluationInput) => {
  const read = `trigger/${trigger.id}`
  return trigger.text.length <= 600
    ? { text: trigger.text }
    : {
        text: `${trigger.text.slice(0, 600)}…`,
        chars: trigger.text.length,
        read
      }
}

const triggerBatchCard = (trigger: RouterEvaluationInput) => ({
  trigger_id: trigger.id,
  source: trigger.sourceId,
  actor: trigger.actor ?? null,
  thread: trigger.threadId,
  human: trigger.human === true,
  at: trigger.occurredAt,
  preview: preview(trigger.text),
  chars: trigger.text.length,
  read: `trigger/${trigger.id}`
})

interface RelatedTicketRow {
  readonly id: string
  readonly title: string
  readonly status: "open" | "ended"
  readonly outcome: string | null
  readonly end_reason: string | null
  readonly strength: "explicit" | "inferred"
  readonly assignment_state: "pending" | "running" | "ended" | null
  readonly report_summary: string | null
}

const relatedTicketCard = (row: RelatedTicketRow) => ({
  ticket_id: row.id,
  title: row.title,
  state:
    row.status === "ended"
      ? (row.outcome ?? "closed")
      : row.assignment_state === "pending" || row.assignment_state === "running"
        ? "working"
        : "idle",
  strength: row.strength,
  ...(row.end_reason === null
    ? {}
    : { ended: { by: "executor", reason: row.end_reason } }),
  preview: preview(row.report_summary ?? ""),
  read: `ticket/${row.id}`
})

const jsonObject = (value: unknown): Schema.JsonObject => {
  try {
    const serialized = JSON.stringify(value ?? {})
    if (serialized === undefined) return {}
    const decoded = Schema.decodeUnknownResult(Schema.JsonObject)(
      JSON.parse(serialized)
    )
    return Result.isSuccess(decoded) ? decoded.success : {}
  } catch {
    return {}
  }
}

const rawEventData = (event: RouterAgentEvent): Schema.JsonObject => {
  const raw = jsonObject({ type: event.type, event: event.raw })
  return JSON.stringify(raw).length <= 100_000
    ? raw
    : jsonObject({
        type: event.type,
        projection: "omitted because the serialized event exceeds 100000 bytes"
      })
}

const contentText = (event: RouterAgentEvent): string | null => {
  const text =
    event.text ??
    event.errorMessage ??
    (event.toolName === undefined ? null : `${event.type}: ${event.toolName}`)
  if (text === null || text === undefined) return null
  return text.length <= 20_000 ? text : `${text.slice(0, 20_000)}…`
}

const projectSessionEvent = (
  sessionId: string,
  cursor: number,
  index: number,
  event: RouterAgentEvent,
  entryAt: string
): RouterEvaluationSessionLog => {
  const entryId = `${sessionId}-${cursor + index + 1}`
  if (event.type === "message_end") {
    return {
      entryId,
      entryType: "message",
      role: event.role ?? null,
      content: contentText(event),
      rawData: rawEventData(event),
      truncated: (event.text?.length ?? 0) > 20_000,
      entryAt
    }
  }
  if (event.type === "agent_start") {
    return {
      entryId,
      entryType: "session_info",
      content: contentText(event),
      rawData: rawEventData(event),
      entryAt
    }
  }
  return {
    entryId,
    entryType: "custom",
    customType: `pi/${event.type}`,
    content: contentText(event),
    rawData: rawEventData(event),
    entryAt
  }
}

const systemPromptFor = (input: EvaluateRouterThread) =>
  `${prototypeRouterSystemPrompt}\n\n## control-plane operation contract\n${input.instruction}`

/**
 * `RouterEvaluator` adapter over the pi-coding-agent RouterAgent.
 *
 * The adapter binds prototype-baseline orchestrator tools to the SQL control
 * plane, sends each evaluation as a prototype candidate card, and persists the
 * pi binding in the channel router session snapshot. Final model text is only
 * a report; routing effects are produced by the orchestrator tool calls.
 */
export const deepSeekRouterEvaluatorLayer: Layer.Layer<
  RouterEvaluator,
  never,
  RouterAgent | RouterOrchestration | SqlClient.SqlClient
> = Layer.effect(
  RouterEvaluator,
  Effect.gen(function* () {
    const router = yield* RouterAgent
    const orchestration = yield* RouterOrchestration
    const sql = yield* SqlClient.SqlClient
    const sessions = new Map<string, ActiveEvaluationSession>()
    const lifecycleLock = yield* Semaphore.make(1)

    const run = <A>(effect: Effect.Effect<A, unknown>): Promise<A> =>
      Effect.runPromise(effect)

    const orchestrationClient = (
      channelId: string,
      routerSessionId: string
    ): RouterOrchestrationClient => ({
      read: (input) =>
        run(orchestration.read({ channelId, routerSessionId, ...input })),
      route: (input) =>
        run(orchestration.route({ channelId, routerSessionId, ...input })),
      ticketRetry: (input) =>
        run(
          orchestration.ticketRetry({ channelId, routerSessionId, ...input })
        ),
      ticketRequestStatus: (input) =>
        run(
          orchestration.ticketRequestStatus({
            channelId,
            routerSessionId,
            ...input
          })
        ),
      ticketNote: (input) =>
        run(orchestration.ticketNote({ channelId, routerSessionId, ...input })),
      triggerRequeue: (input) =>
        run(
          orchestration.triggerRequeue({ channelId, routerSessionId, ...input })
        ),
      eval: (input) =>
        run(orchestration.eval({ channelId, routerSessionId, ...input })),
      evalRead: (input) =>
        run(orchestration.evalRead({ channelId, routerSessionId, ...input })),
      evalDecide: (input) =>
        run(orchestration.evalDecide({ channelId, routerSessionId, ...input })),
      reply: (input) =>
        run(orchestration.reply({ channelId, routerSessionId, ...input })),
      threadUnsubscribe: (input) =>
        run(
          orchestration.threadUnsubscribe({
            channelId,
            routerSessionId,
            ...input
          })
        )
    })

    const toolsFor = (channelId: string, routerSessionId: string) => {
      const tools = createOrchestratorTools(
        orchestrationClient(channelId, routerSessionId)
      )
      const apiKey = process.env.DEEPSEEK_API_KEY
      return apiKey === undefined || apiKey.length === 0
        ? tools
        : [...tools, ...createWebTools({ apiKey })]
    }

    const persistSnapshot = (
      routerSessionId: string,
      snapshot: RouterBindingSnapshot
    ) =>
      sql`
        UPDATE agent_sessions
        SET
          state_snapshot = state_snapshot || ${JSON.stringify({ [routerSnapshotKey]: snapshot })}::jsonb,
          status = 'running',
          updated_at = NOW()
        WHERE id = ${routerSessionId}::bigint
      `

    const snapshotFor = (
      binding: RouterSessionBinding,
      systemPrompt: string,
      eventCursor: number
    ): RouterBindingSnapshot => ({
      type: "pi-coding-agent",
      id: binding.id,
      channelId: binding.channelId,
      runtimeSessionId: binding.runtimeSessionId,
      journalFilePath: binding.journalFilePath,
      modelProvider: binding.modelProvider,
      modelId: binding.modelId,
      thinkingLevel: binding.thinkingLevel,
      systemPrompt,
      eventCursor
    })

    const readSnapshot = (
      routerSessionId: string
    ): Effect.Effect<RouterBindingSnapshot | null, RouterEvaluatorError> =>
      sql<{ readonly router: unknown }>`
        SELECT state_snapshot -> 'router' AS router
        FROM agent_sessions
        WHERE id = ${routerSessionId}::bigint
      `.pipe(
        Effect.map((rows) => {
          const decoded = decodeSnapshot(rows[0]?.router)
          return Result.isSuccess(decoded) ? decoded.success : null
        }),
        Effect.mapError(evaluatorError("snapshot.read"))
      )

    const activate = (
      input: EvaluateRouterThread,
      binding: RouterSessionBinding,
      systemPrompt: string,
      eventCursor: number
    ): Effect.Effect<ActiveEvaluationSession, RouterEvaluatorError> =>
      persistSnapshot(
        input.routerSessionId,
        snapshotFor(binding, systemPrompt, eventCursor)
      ).pipe(
        Effect.mapError(evaluatorError("snapshot.persist")),
        Effect.as({
          binding,
          eventCursor,
          systemPrompt
        } satisfies ActiveEvaluationSession)
      )

    const ensureSession = Effect.fn("DeepSeekRouterEvaluator.ensureSession")(
      function* (
        input: EvaluateRouterThread
      ): Effect.fn.Return<ActiveEvaluationSession, RouterEvaluatorError> {
        return yield* lifecycleLock.withPermit(ensureSessionInner(input))
      }
    )

    const ensureSessionInner = (
      input: EvaluateRouterThread
    ): Effect.Effect<ActiveEvaluationSession, RouterEvaluatorError> =>
      Effect.gen(function* () {
        const cached = sessions.get(input.routerSessionId)
        if (cached !== undefined) return cached

        const snapshot = yield* readSnapshot(input.routerSessionId)
        const eventCursor = snapshot?.eventCursor ?? 0
        const systemPrompt = snapshot?.systemPrompt ?? systemPromptFor(input)
        const tools = toolsFor(input.channelId, input.routerSessionId)

        let binding: RouterSessionBinding | undefined
        if (snapshot !== null && existsSync(snapshot.journalFilePath)) {
          binding = yield* router
            .resume({
              routerSessionId: snapshot.id,
              channelId: input.channelId,
              journalFilePath: snapshot.journalFilePath,
              expectedRuntimeSessionId: snapshot.runtimeSessionId,
              systemPrompt: snapshot.systemPrompt,
              tools
            })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning(
                  `Router session ${input.routerSessionId} could not resume its journal; starting fresh: ${error.message}`
                ).pipe(Effect.as(undefined))
              )
            )
        }
        if (binding === undefined) {
          binding = yield* router
            .start({
              routerSessionId: input.routerSessionId,
              channelId: input.channelId,
              model: productionRouterModel,
              thinkingLevel: "low",
              systemPrompt,
              tools
            })
            .pipe(Effect.mapError(evaluatorError("start")))
        }

        const active = yield* activate(
          input,
          binding,
          systemPrompt,
          eventCursor
        )
        sessions.set(input.routerSessionId, active)
        return active
      })

    const queryRelatedTickets = (input: EvaluateRouterThread) =>
      sql<RelatedTicketRow>`
        SELECT
          t.id::text AS id,
          t.title,
          t.status,
          t.outcome,
          t.end_reason,
          m.strength,
          a.state AS assignment_state,
          a.report_summary
        FROM thread_subscriptions ts
        JOIN tickets t ON t.id = ts.ticket_id
        JOIN mandates m ON m.id = t.mandate_id
        LEFT JOIN LATERAL (
          SELECT state, report_summary
          FROM assignments
          WHERE ticket_id = t.id
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        ) a ON TRUE
        WHERE ts.thread_id = ${input.threadId}::bigint
          AND ts.dropped_at IS NULL
        ORDER BY t.status = 'open' DESC, t.updated_at DESC, t.id DESC
        LIMIT 8
      `.pipe(Effect.mapError(evaluatorError("candidate.relatedTickets")))

    const candidateCard = (
      input: EvaluateRouterThread,
      relatedTickets: ReadonlyArray<RelatedTicketRow>
    ) => {
      const primary =
        input.inputs.find((trigger) => trigger.id === input.primaryTriggerId) ??
        input.inputs[input.inputs.length - 1]
      if (primary === undefined) {
        throw new RouterEvaluatorError({
          operation: "candidate.primary",
          message: `Eval ${input.evalId} has no triggers`
        })
      }
      const others = input.inputs.filter((trigger) => trigger.id !== primary.id)
      return {
        trigger_id: primary.id,
        from: primary.actor ?? "unknown",
        thread: input.threadId,
        at: primary.occurredAt,
        ...cappedTriggerText(primary),
        ...(primary.url === null || primary.url === undefined
          ? {}
          : { source_url: primary.url }),
        strength: input.strength,
        mode: "auto",
        ...(others.length === 0 ? {} : { batch: others.map(triggerBatchCard) }),
        ...(relatedTickets.length === 0
          ? {}
          : {
              related_tickets: relatedTickets.map(relatedTicketCard),
              tickets_total: relatedTickets.length
            }),
        next_action:
          input.strength === "explicit"
            ? "Route it with orchestrator_route as dispatch says: accept, attach, stop or ignore."
            : "Ignore it with orchestrator_route if the card shows it touches no enabled rule; else assess it with orchestrator_eval, orchestrator_eval_read, then orchestrator_eval_decide."
      }
    }

    const evaluate = Effect.fn("DeepSeekRouterEvaluator.evaluate")(function* (
      input: EvaluateRouterThread
    ): Effect.fn.Return<RouterThreadEvaluation, RouterEvaluatorError> {
      const session = yield* ensureSession(input)
      const relatedTickets = yield* queryRelatedTickets(input)
      const result = yield* router
        .prompt(session.binding, {
          text: JSON.stringify(candidateCard(input, relatedTickets), null, 2)
        })
        .pipe(Effect.mapError(evaluatorError("prompt")))

      if (result.errorMessage !== undefined) {
        return yield* new RouterEvaluatorError({
          operation: "prompt",
          message: `Router model run failed for session ${input.routerSessionId}: ${result.errorMessage}`
        })
      }

      const entryAt = new Date().toISOString()
      const sessionLogs = result.events.map((event, index) =>
        projectSessionEvent(
          session.binding.id,
          session.eventCursor,
          index,
          event,
          entryAt
        )
      )

      session.eventCursor += result.events.length
      yield* persistSnapshot(
        input.routerSessionId,
        snapshotFor(session.binding, session.systemPrompt, session.eventCursor)
      ).pipe(Effect.mapError(evaluatorError("snapshot.persist")))

      return {
        responseText: result.responseText,
        sessionLogs
      } satisfies RouterThreadEvaluation
    })

    return RouterEvaluator.of({ evaluate })
  })
)

/**
 * Composes the DeepSeek `RouterEvaluator` with the pi router runtime and SQL
 * orchestration operations.
 */
export const piDeepSeekRouterEvaluatorLayer = (
  journalRootDirectory: string
): Layer.Layer<RouterEvaluator, never, SqlClient.SqlClient> =>
  deepSeekRouterEvaluatorLayer.pipe(
    Layer.provide(piRouterAgentLayer(journalRootDirectory)),
    Layer.provide(SqlRouterOrchestration)
  )
