import {
  piRouterAgentLayer,
  projectRuntimeSessionEvents,
  productionRouterModel,
  RouterAgent,
  type RouterSessionBinding
} from "@ds-tag/agents-router"
import {
  RouterEvaluator,
  RouterEvaluatorError,
  type EvaluateRouterThread,
  type RouterEvaluationSessionLog,
  type RouterThreadEvaluation
} from "@ds-tag/control-plane"
import { Effect, Layer, Result, Schema, Semaphore } from "effect"
import { SqlClient } from "effect/sql"
import { existsSync } from "node:fs"

const routerSnapshotKey = "router"

const RouterBindingSnapshot = Schema.Struct({
  type: Schema.Literal("pi-agent-core"),
  id: Schema.String,
  channelId: Schema.String,
  runtimeSessionId: Schema.String,
  journalFilePath: Schema.String,
  modelProvider: Schema.String,
  modelId: Schema.String,
  thinkingLevel: Schema.String,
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

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Extracts the first parseable JSON object from model output.
 *
 * The scan is brace-balanced and string-aware, so braces inside JSON string
 * literals do not confuse the boundary detection. Markdown code fences and
 * surrounding prose are naturally skipped because they do not open a brace.
 * Returns the normalized `JSON.stringify` of the first object that parses,
 * or the trimmed original text when no JSON object is present.
 */
export const extractJsonObjectText = (text: string): string => {
  const trimmed = text.trim()
  try {
    const direct: unknown = JSON.parse(trimmed)
    if (isJsonObject(direct)) return JSON.stringify(direct)
  } catch {
    void 0
  }

  for (let start = 0; start < trimmed.length; start++) {
    if (trimmed.charCodeAt(start) !== 0x7b) continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < trimmed.length; i++) {
      const char = trimmed[i]
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (char === "\\") {
          escaped = true
        } else if (char === '"') {
          inString = false
        }
        continue
      }
      if (char === '"') {
        inString = true
      } else if (char === "{") {
        depth += 1
      } else if (char === "}") {
        depth -= 1
        if (depth === 0) {
          const candidate = trimmed.slice(start, i + 1)
          try {
            const parsed: unknown = JSON.parse(candidate)
            if (isJsonObject(parsed)) return JSON.stringify(parsed)
          } catch {
            void 0
          }
          break
        }
      }
    }
  }
  return trimmed
}

interface ActiveEvaluationSession {
  binding: RouterSessionBinding
  eventCursor: number
}

/**
 * `RouterEvaluator` adapter over the pi-agent-core `RouterAgent`.
 *
 * Fresh logical sessions start on `deepseek-flash` with thinking level `low`.
 * The binding (journal path, runtime session id, model selection) and the
 * projected event cursor are persisted in the channel router's
 * `agent_sessions.state_snapshot.router` field so process restarts resume the
 * journaled RuntimeSession instead of starting over. Model responses are
 * passed through `extractJsonObjectText` so markdown or prose around the
 * decision JSON does not break contract decoding. `DEEPSEEK_API_KEY` is read
 * only by the pi-ai provider at request time and never logged here.
 */
export const deepSeekRouterEvaluatorLayer: Layer.Layer<
  RouterEvaluator,
  never,
  RouterAgent | SqlClient.SqlClient
> = Layer.effect(
  RouterEvaluator,
  Effect.gen(function* () {
    const router = yield* RouterAgent
    const sql = yield* SqlClient.SqlClient
    const sessions = new Map<string, ActiveEvaluationSession>()
    const lifecycleLock = yield* Semaphore.make(1)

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
      eventCursor: number
    ): Effect.Effect<ActiveEvaluationSession, RouterEvaluatorError> =>
      persistSnapshot(input.routerSessionId, {
        type: "pi-agent-core",
        id: binding.id,
        channelId: binding.channelId,
        runtimeSessionId: binding.runtimeSessionId,
        journalFilePath: binding.journalFilePath,
        modelProvider: binding.modelProvider,
        modelId: binding.modelId,
        thinkingLevel: binding.thinkingLevel,
        eventCursor
      }).pipe(
        Effect.mapError(evaluatorError("snapshot.persist")),
        Effect.as({ binding, eventCursor } satisfies ActiveEvaluationSession)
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

        let binding: RouterSessionBinding | undefined
        if (snapshot !== null && existsSync(snapshot.journalFilePath)) {
          binding = yield* router
            .resume({
              routerSessionId: snapshot.id,
              channelId: input.channelId,
              journalFilePath: snapshot.journalFilePath,
              expectedRuntimeSessionId: snapshot.runtimeSessionId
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
              routerSessionId: `router-${input.routerSessionId}`,
              channelId: input.channelId,
              model: productionRouterModel,
              thinkingLevel: "low"
            })
            .pipe(Effect.mapError(evaluatorError("start")))
        }

        const active = yield* activate(input, binding, eventCursor)
        sessions.set(input.routerSessionId, active)
        return active
      })

    const evaluate = Effect.fn("DeepSeekRouterEvaluator.evaluate")(function* (
      input: EvaluateRouterThread
    ): Effect.fn.Return<RouterThreadEvaluation, RouterEvaluatorError> {
      const session = yield* ensureSession(input)
      const result = yield* router
        .prompt(session.binding, {
          inputs: input.inputs,
          instruction: input.instruction
        })
        .pipe(Effect.mapError(evaluatorError("prompt")))

      if (result.errorMessage !== undefined) {
        return yield* new RouterEvaluatorError({
          operation: "prompt",
          message: `Router model run failed for session ${input.routerSessionId}: ${result.errorMessage}`
        })
      }

      const records = projectRuntimeSessionEvents(
        result.events,
        {},
        session.eventCursor + 1
      )
      const sessionLogs = records.map(
        (record) =>
          ({
            entryId: `${session.binding.id}-${record.entryId}`,
            parentEntryId: record.parentEntryId,
            entryType: record.entryType,
            customType: record.customType ?? null,
            role: record.role ?? null,
            content: record.content ?? null,
            rawData: record.rawEntry as Schema.JsonObject,
            truncated: record.truncated,
            truncation: (record.truncation ?? null) as Schema.JsonObject | null,
            entryAt: record.entryAt
          }) satisfies RouterEvaluationSessionLog
      )

      session.eventCursor += result.events.length
      yield* persistSnapshot(input.routerSessionId, {
        type: "pi-agent-core",
        id: session.binding.id,
        channelId: session.binding.channelId,
        runtimeSessionId: session.binding.runtimeSessionId,
        journalFilePath: session.binding.journalFilePath,
        modelProvider: session.binding.modelProvider,
        modelId: session.binding.modelId,
        thinkingLevel: session.binding.thinkingLevel,
        eventCursor: session.eventCursor
      }).pipe(Effect.mapError(evaluatorError("snapshot.persist")))

      return {
        responseText: extractJsonObjectText(result.responseText),
        sessionLogs
      } satisfies RouterThreadEvaluation
    })

    return RouterEvaluator.of({ evaluate })
  })
)

/**
 * Composes the DeepSeek `RouterEvaluator` with the pi router runtime.
 *
 * Journals live under `journalRootDirectory`; the model resolver registers the
 * DeepSeek provider and reads `DEEPSEEK_API_KEY` lazily at prompt time.
 */
export const piDeepSeekRouterEvaluatorLayer = (
  journalRootDirectory: string
): Layer.Layer<RouterEvaluator, never, SqlClient.SqlClient> =>
  deepSeekRouterEvaluatorLayer.pipe(
    Layer.provide(piRouterAgentLayer(journalRootDirectory))
  )
