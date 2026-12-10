import type { AgentTool, ThinkingLevel } from "@earendil-works/pi-agent-core"
import {
  Context,
  Effect,
  Layer,
  Queue,
  Schema,
  Semaphore,
  Stream
} from "effect"
import {
  productionRouterModel,
  RouterModelResolver
} from "./RouterModelResolver.js"
import type { ResolveRouterModelInput } from "./RouterModelResolver.js"
import type {
  RuntimeMemoryBootstrap,
  RuntimeModelBinding,
  RuntimePromptResult,
  RuntimeSessionClient,
  RuntimeSessionEvent
} from "./RuntimeSession.js"
import { RuntimeAgentFactory, RuntimeSessionFactory } from "./RuntimeSession.js"
import { RuntimeJournalStore } from "./RuntimeJournal.js"

/**
 * Default system instructions for a channel-scoped router that does not execute
 * delegated work itself.
 */
export const defaultRouterSystemPrompt =
  "You are a Router Agent for ds-tag. Maintain continuity for one channel, evaluate incoming inputs in batches, decide whether no action, an external reply, or delegated ticket work is appropriate, and do not perform implementation work yourself. Be concise and explicit about decisions."

/**
 * A typed piece of context delivered to the router.
 *
 * `kind` remains a string so control-plane code can evolve input types without
 * changing this adapter. `threadId` and `sourceId` are optional because notes
 * and operator input may not belong to an external source thread.
 */
export interface RouterInput {
  readonly id: string
  readonly kind: string
  readonly text: string
  readonly threadId?: string
  readonly sourceId?: string
  readonly occurredAt?: string
  readonly human?: boolean
  readonly context?: boolean
}

/**
 * Configuration for a fresh logical router session.
 *
 * `routerSessionId` is the stable logical identity. `runtimeSessionId`, when
 * supplied, names the first RuntimeSession journal and need not be related to
 * the logical id. When `memory` is omitted, the default router system prompt is
 * used; when supplied, its contents are caller-controlled exactly.
 */
export interface StartRouterSessionInput {
  readonly routerSessionId: string
  readonly channelId: string
  readonly memory?: RuntimeMemoryBootstrap
  readonly model?: ResolveRouterModelInput
  readonly thinkingLevel?: ThinkingLevel
  readonly tools?: ReadonlyArray<AgentTool>
  readonly runtimeSessionId?: string
}

/**
 * Configuration for exact crash recovery of one logical router session.
 *
 * The journaled model and thinking level are authoritative. The journal file
 * is reopened for append; it is not copied, compacted, summarized, or reset.
 */
export interface ResumeRouterSessionInput {
  readonly routerSessionId: string
  readonly channelId: string
  readonly journalFilePath: string
  readonly expectedRuntimeSessionId?: string
  readonly tools?: ReadonlyArray<AgentTool>
}

/**
 * Input for a deliberate ContextReset.
 *
 * A reset creates a fresh RuntimeSession and journal using exactly the supplied
 * memory bootstrap. The previous journal remains intact after the previous
 * RuntimeSession is disposed. This operation is independent from crash
 * recovery and must not be used to resume a journal.
 */
export interface ResetRouterContextInput {
  readonly memory: RuntimeMemoryBootstrap
  readonly runtimeSessionId?: string
  readonly model?: ResolveRouterModelInput
  readonly thinkingLevel?: ThinkingLevel
  readonly tools?: ReadonlyArray<AgentTool>
}

/**
 * A snapshot binding for an active logical router session.
 *
 * `id` is the stable logical identity used for later operations. Runtime and
 * journal identifiers describe the RuntimeSession current when the binding was
 * produced; after ContextReset, use the newly returned binding for current
 * runtime metadata.
 */
export interface RouterSessionBinding {
  readonly type: "pi-agent-core"
  readonly id: string
  readonly channelId: string
  readonly runtimeSessionId: string
  readonly journalFilePath: string
  readonly modelProvider: string
  readonly modelId: string
  readonly thinkingLevel: ThinkingLevel
}

/** A batched router prompt. */
export interface RouterPromptInput {
  readonly inputs: ReadonlyArray<RouterInput>
  readonly instruction?: string
}

/** A normalized router event emitted by the underlying RuntimeSession. */
export type RouterAgentEvent = RuntimeSessionEvent

/** The result of one serialized router run. */
export type RouterPromptResult = RuntimePromptResult

/** A typed router adapter failure. */
export class RouterAgentError extends Schema.TaggedError<RouterAgentError>()(
  "RouterAgentError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const routerError = (operation: string) => (cause: unknown) =>
  new RouterAgentError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

const renderInput = (input: RouterInput) => {
  const attributes = [
    `id="${escapeXml(input.id)}"`,
    `kind="${escapeXml(input.kind)}"`,
    input.threadId === undefined
      ? undefined
      : `threadId="${escapeXml(input.threadId)}"`,
    input.sourceId === undefined
      ? undefined
      : `sourceId="${escapeXml(input.sourceId)}"`,
    input.occurredAt === undefined
      ? undefined
      : `occurredAt="${escapeXml(input.occurredAt)}"`,
    input.human ? `human="true"` : undefined,
    input.context ? `context="true"` : undefined
  ]
    .filter((attribute) => attribute !== undefined)
    .join(" ")
  return `<input ${attributes}>\n${escapeXml(input.text)}\n</input>`
}

/**
 * Renders a batch of router inputs into the prompt sent to the model.
 *
 * XML-like delimiters escape input text and attributes so trigger content
 * cannot prematurely close the delimiter intended by the adapter.
 */
export const renderRouterPrompt = (input: RouterPromptInput): string => {
  const lines = [
    "<router-inputs>",
    ...input.inputs.map(renderInput),
    "</router-inputs>"
  ]
  if (input.instruction !== undefined) {
    lines.push(
      "",
      "<router-instruction>",
      escapeXml(input.instruction),
      "</router-instruction>"
    )
  }
  return lines.join("\n")
}

interface ActiveRouterSession {
  binding: RouterSessionBinding
  runtime: RuntimeSessionClient
  readonly lock: Semaphore.Semaphore
  model: ResolveRouterModelInput
  thinkingLevel: ThinkingLevel
  tools: ReadonlyArray<AgentTool>
}

const makeBinding = (
  logicalId: string,
  channelId: string,
  runtime: RuntimeSessionClient,
  model: RuntimeModelBinding,
  thinkingLevel: ThinkingLevel
): RouterSessionBinding => ({
  type: "pi-agent-core",
  id: logicalId,
  channelId,
  runtimeSessionId: runtime.runtimeSessionId,
  journalFilePath: runtime.journalFilePath,
  modelProvider: model.model.provider,
  modelId: model.model.id,
  thinkingLevel
})

/**
 * Effect service for logical Router Agent sessions.
 *
 * The service owns in-process logical session lifecycle only. A logical router
 * session can be recovered exactly from its current RuntimeSession journal, or
 * deliberately moved to a fresh RuntimeSession through ContextReset. It does
 * not store control-plane state and does not treat reset as crash recovery.
 */
export class RouterAgent extends Context.Service<
  RouterAgent,
  {
    /**
     * Creates and activates one fresh logical router session.
     *
     * The effect fails when `routerSessionId` is already active, the model is
     * unknown, or RuntimeSession construction fails.
     */
    start(
      input: StartRouterSessionInput
    ): Effect.Effect<RouterSessionBinding, RouterAgentError>
    /**
     * Reconstructs one logical router session from an existing journal.
     *
     * The journal's model and thinking level are authoritative. Use `continue`
     * when inspection shows that the transcript ends in a user or tool-result
     * message after a crash.
     */
    resume(
      input: ResumeRouterSessionInput
    ): Effect.Effect<RouterSessionBinding, RouterAgentError>
    /**
     * Sends one rendered input batch to the active RuntimeSession.
     *
     * Runs are serialized per logical session. Events are collected only for
     * the duration of this call; use `events` for continuous observation.
     */
    prompt(
      binding: RouterSessionBinding,
      input: RouterPromptInput
    ): Effect.Effect<RouterPromptResult, RouterAgentError>
    /**
     * Continues generation from the current reconstructed transcript.
     *
     * This is the crash-recovery operation for a transcript whose last
     * committed runtime message is a user or tool-result message.
     */
    continue(
      binding: RouterSessionBinding
    ): Effect.Effect<RouterPromptResult, RouterAgentError>
    /**
     * Replaces the active RuntimeSession with a fresh journaled runtime.
     *
     * The supplied memory bootstrap is the complete initial memory of the new
     * runtime. The old journal file is closed and left intact.
     */
    resetContext(
      binding: RouterSessionBinding,
      input: ResetRouterContextInput
    ): Effect.Effect<RouterSessionBinding, RouterAgentError>
    /**
     * Subscribes to live events for an active logical router session.
     *
     * The stream has no replay buffer and does not include events emitted
     * before subscription.
     */
    events(
      binding: RouterSessionBinding
    ): Stream.Stream<RouterAgentEvent, RouterAgentError>
    /**
     * Disposes the active RuntimeSession and removes the logical binding.
     *
     * Disposal closes but never deletes the active journal.
     */
    stop(binding: RouterSessionBinding): Effect.Effect<void, RouterAgentError>
  }
>()("ds-tag/agents-router/RouterAgent") {
  /** Router service layer backed by RuntimeSessionFactory and RouterModelResolver. */
  static readonly layer: Layer.Layer<
    RouterAgent,
    never,
    RuntimeSessionFactory | RouterModelResolver
  > = Layer.effect(
    RouterAgent,
    Effect.gen(function* () {
      const runtimeFactory = yield* RuntimeSessionFactory
      const modelResolver = yield* RouterModelResolver
      const lifecycleLock = yield* Semaphore.make(1)
      const sessions = new Map<string, ActiveRouterSession>()

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const activeSessions = [...sessions.values()]
          sessions.clear()
          yield* Effect.forEach(activeSessions, (active) =>
            Effect.ignore(Effect.promise(() => active.runtime.dispose()))
          )
        })
      )

      const resolveModel = (
        input: ResolveRouterModelInput,
        operation: string
      ) =>
        modelResolver
          .resolve(input)
          .pipe(Effect.mapError(routerError(operation)))

      const getSession = (
        binding: RouterSessionBinding,
        operation: string
      ): Effect.Effect<ActiveRouterSession, RouterAgentError> =>
        Effect.suspend(() => {
          const active = sessions.get(binding.id)
          if (active === undefined) {
            return Effect.fail(
              new RouterAgentError({
                operation,
                message: `Router session ${binding.id} is not active`
              })
            )
          }
          return Effect.succeed(active)
        })

      const ensureCurrent = (
        binding: RouterSessionBinding,
        active: ActiveRouterSession,
        operation: string
      ): Effect.Effect<void, RouterAgentError> =>
        sessions.get(binding.id) === active
          ? Effect.void
          : Effect.fail(
              new RouterAgentError({
                operation,
                message: `Router session ${binding.id} is not active`
              })
            )

      const start = Effect.fn("RouterAgent.start")((input) =>
        lifecycleLock.withPermit(
          Effect.gen(function* () {
            if (sessions.has(input.routerSessionId)) {
              return yield* new RouterAgentError({
                operation: "start",
                message: `Router session ${input.routerSessionId} is already active`
              })
            }
            const modelSelection = input.model ?? productionRouterModel
            const model = yield* resolveModel(modelSelection, "start.model")
            const thinkingLevel = input.thinkingLevel ?? "off"
            const tools = [...(input.tools ?? [])]
            const runtime = yield* runtimeFactory
              .create({
                lifecycle: {
                  mode: "fresh",
                  runtimeSessionId: input.runtimeSessionId,
                  memory: input.memory ?? {
                    systemPrompt: defaultRouterSystemPrompt
                  }
                },
                model,
                thinkingLevel,
                tools
              })
              .pipe(Effect.mapError(routerError("start.runtime")))
            const binding = makeBinding(
              input.routerSessionId,
              input.channelId,
              runtime,
              model,
              thinkingLevel
            )
            sessions.set(input.routerSessionId, {
              binding,
              runtime,
              lock: yield* Semaphore.make(1),
              model: modelSelection,
              thinkingLevel,
              tools
            })
            return binding
          })
        )
      )

      const resume = Effect.fn("RouterAgent.resume")((input) =>
        lifecycleLock.withPermit(
          Effect.gen(function* () {
            if (sessions.has(input.routerSessionId)) {
              return yield* new RouterAgentError({
                operation: "resume",
                message: `Router session ${input.routerSessionId} is already active`
              })
            }
            const snapshot = yield* runtimeFactory
              .inspect({
                filePath: input.journalFilePath,
                expectedRuntimeSessionId: input.expectedRuntimeSessionId
              })
              .pipe(Effect.mapError(routerError("resume.inspect")))
            if (snapshot.model === undefined) {
              return yield* new RouterAgentError({
                operation: "resume",
                message: `Runtime journal ${input.journalFilePath} does not contain a model selection`
              })
            }
            const modelSelection = {
              provider: snapshot.model.provider,
              modelId: snapshot.model.modelId
            }
            const model = yield* resolveModel(modelSelection, "resume.model")
            const thinkingLevel = snapshot.thinkingLevel ?? "off"
            const tools = [...(input.tools ?? [])]
            const runtime = yield* runtimeFactory
              .create({
                lifecycle: {
                  mode: "resume",
                  journalFilePath: input.journalFilePath,
                  expectedRuntimeSessionId: input.expectedRuntimeSessionId
                },
                model,
                tools
              })
              .pipe(Effect.mapError(routerError("resume.runtime")))
            const binding = makeBinding(
              input.routerSessionId,
              input.channelId,
              runtime,
              model,
              thinkingLevel
            )
            sessions.set(input.routerSessionId, {
              binding,
              runtime,
              lock: yield* Semaphore.make(1),
              model: modelSelection,
              thinkingLevel,
              tools
            })
            return binding
          })
        )
      )

      const runExclusive = (
        binding: RouterSessionBinding,
        operation: string,
        run: (runtime: RuntimeSessionClient) => Promise<RuntimePromptResult>
      ): Effect.Effect<RouterPromptResult, RouterAgentError> =>
        Effect.gen(function* () {
          const active = yield* getSession(binding, operation)
          return yield* active.lock.withPermit(
            Effect.gen(function* () {
              yield* ensureCurrent(binding, active, operation)
              return yield* Effect.tryPromise({
                try: () => run(active.runtime),
                catch: routerError(operation)
              })
            })
          )
        })

      const prompt = Effect.fn("RouterAgent.prompt")(
        function* (binding, input) {
          return yield* runExclusive(binding, "prompt", (runtime) =>
            runtime.prompt(renderRouterPrompt(input))
          )
        }
      )

      const continueRun = Effect.fn("RouterAgent.continue")(
        function* (binding) {
          return yield* runExclusive(binding, "continue", (runtime) =>
            runtime.continue()
          )
        }
      )

      const resetContext = Effect.fn("RouterAgent.resetContext")(
        function* (binding, input) {
          const active = yield* getSession(binding, "resetContext")
          return yield* active.lock.withPermit(
            Effect.gen(function* () {
              yield* ensureCurrent(binding, active, "resetContext")
              const modelSelection = input.model ?? active.model
              const model = yield* resolveModel(
                modelSelection,
                "resetContext.model"
              )
              const thinkingLevel = input.thinkingLevel ?? active.thinkingLevel
              const tools = [...(input.tools ?? active.tools)]
              const nextRuntime = yield* runtimeFactory
                .create({
                  lifecycle: {
                    mode: "fresh",
                    runtimeSessionId: input.runtimeSessionId,
                    memory: input.memory
                  },
                  model,
                  thinkingLevel,
                  tools
                })
                .pipe(Effect.mapError(routerError("resetContext.runtime")))
              const replace = Effect.gen(function* () {
                yield* Effect.tryPromise({
                  try: () => active.runtime.dispose(),
                  catch: routerError("resetContext.dispose")
                })
                const nextBinding = makeBinding(
                  binding.id,
                  binding.channelId,
                  nextRuntime,
                  model,
                  thinkingLevel
                )
                active.binding = nextBinding
                active.runtime = nextRuntime
                active.model = modelSelection
                active.thinkingLevel = thinkingLevel
                active.tools = tools
                sessions.set(binding.id, active)
                return nextBinding
              })
              return yield* replace.pipe(
                Effect.tapError(() =>
                  Effect.ignore(Effect.promise(() => nextRuntime.dispose()))
                )
              )
            })
          )
        }
      )

      const events = (binding: RouterSessionBinding) =>
        Stream.unwrap(
          getSession(binding, "events").pipe(
            Effect.map((active) =>
              Stream.callback<RouterAgentEvent>(
                Effect.fn(function* (queue) {
                  yield* Effect.acquireRelease(
                    Effect.sync(() =>
                      active.runtime.subscribe((event) => {
                        Queue.offerUnsafe(queue, event)
                      })
                    ),
                    (unsubscribe) => Effect.sync(() => unsubscribe())
                  )
                })
              )
            )
          )
        )

      const stop = Effect.fn("RouterAgent.stop")((binding) =>
        lifecycleLock.withPermit(
          Effect.gen(function* () {
            const active = sessions.get(binding.id)
            if (active === undefined) {
              return yield* new RouterAgentError({
                operation: "stop",
                message: `Router session ${binding.id} is not active`
              })
            }
            yield* active.lock.withPermit(
              Effect.gen(function* () {
                yield* Effect.tryPromise({
                  try: () => active.runtime.dispose(),
                  catch: routerError("stop")
                })
                sessions.delete(binding.id)
              })
            )
          })
        )
      )

      return RouterAgent.of({
        start,
        resume,
        prompt,
        continue: continueRun,
        resetContext,
        events,
        stop
      })
    })
  )
}

/**
 * Creates the production router layer using pi-agent-core and pi-ai.
 *
 * Journals are stored below `journalRootDirectory`. No provider API call is
 * made while constructing the layer or sessions; DeepSeek credentials from
 * `DEEPSEEK_API_KEY` are used only when a prompt reaches the model.
 */
export const piRouterAgentLayer = (
  journalRootDirectory: string
): Layer.Layer<RouterAgent> => {
  const runtimeDependencies = Layer.mergeAll(
    RuntimeAgentFactory.layer,
    RuntimeJournalStore.layer(journalRootDirectory)
  )
  const runtimeLayer = RuntimeSessionFactory.layer.pipe(
    Layer.provide(runtimeDependencies)
  )
  return RouterAgent.layer.pipe(
    Layer.provide(Layer.mergeAll(runtimeLayer, RouterModelResolver.layer))
  )
}
