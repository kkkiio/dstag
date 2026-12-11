import type { ThinkingLevel } from "@earendil-works/pi-agent-core"
import type { Api, Model } from "@earendil-works/pi-ai"
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all"
import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type ToolDefinition
} from "@earendil-works/pi-coding-agent"
import {
  Context,
  Effect,
  Layer,
  Queue,
  Schema,
  Semaphore,
  Stream
} from "effect"
import { join } from "node:path"
import { prototypeRouterSystemPrompt } from "./RouterPrompts.js"

/**
 * Default system instructions for a channel-scoped router that does not execute
 * delegated work itself.
 */
export const defaultRouterSystemPrompt = prototypeRouterSystemPrompt

/** Input selecting one catalog model by provider and model id. */
export interface ResolveRouterModelInput {
  readonly provider: string
  readonly modelId: string
}

/** The first production model supported by the Router runtime. */
export const productionRouterModel = {
  provider: "deepseek",
  modelId: "deepseek-flash"
} as const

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
 * `routerSessionId` is the stable logical identity. `workingDirectory` is a
 * neutral caller-supplied cwd; no project resources are discovered from it
 * because extensions, skills, prompt templates, themes, and context files are
 * all disabled. `sessionDirectory` is where the pi session journal is written;
 * both default to the layer-level directories.
 */
export interface StartRouterSessionInput {
  readonly routerSessionId: string
  readonly channelId: string
  readonly systemPrompt?: string
  readonly model?: ResolveRouterModelInput
  readonly thinkingLevel?: ThinkingLevel
  readonly tools?: ReadonlyArray<ToolDefinition>
  readonly workingDirectory?: string
  readonly sessionDirectory?: string
}

/**
 * Configuration for crash recovery of one logical router session.
 *
 * `journalFilePath` is the pi session file path from the binding. The
 * journaled model and thinking level are authoritative; the file is reopened
 * for append, not copied or compacted.
 */
export interface ResumeRouterSessionInput {
  readonly routerSessionId: string
  readonly channelId: string
  readonly journalFilePath: string
  readonly expectedRuntimeSessionId?: string
  /**
   * The system prompt the original session was started with.
   *
   * pi rebuilds the system prompt from the resource loader on resume and
   * patches the transcript when it differs, so a resumed session must be
   * given the same prompt to preserve continuity. Defaults to the standard
   * router prompt.
   */
  readonly systemPrompt?: string
  readonly tools?: ReadonlyArray<ToolDefinition>
  readonly workingDirectory?: string
  readonly sessionDirectory?: string
}

/**
 * Input for a deliberate ContextReset.
 *
 * A reset creates a fresh pi session and journal using exactly the supplied
 * system prompt. The previous journal remains intact after the previous
 * session is disposed.
 */
export interface ResetRouterContextInput {
  readonly systemPrompt?: string
  readonly model?: ResolveRouterModelInput
  readonly thinkingLevel?: ThinkingLevel
  readonly tools?: ReadonlyArray<ToolDefinition>
}

/**
 * A snapshot binding for an active logical router session.
 *
 * `id` is the stable logical identity used for later operations.
 * `runtimeSessionId` is the pi session id and `journalFilePath` the pi session
 * file backing it; both change after ContextReset.
 */
export interface RouterSessionBinding {
  readonly type: "pi-coding-agent"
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
  readonly inputs?: ReadonlyArray<RouterInput>
  readonly instruction?: string
  readonly text?: string
}

/**
 * A lightweight normalized event emitted by the underlying pi session.
 *
 * `type` is the pi `AgentSessionEvent` type. `raw` carries the original event
 * for inspection; the remaining fields project commonly needed parts of
 * message and tool-execution events. SessionLogs projection and memory
 * persistence are TODO and deliberately not part of this shape.
 */
export interface RouterAgentEvent {
  readonly type: string
  readonly role?: string
  readonly text?: string
  readonly toolName?: string
  readonly isError?: boolean
  readonly errorMessage?: string
  readonly raw: unknown
}

/** The result of one serialized router run. */
export interface RouterPromptResult {
  readonly responseText: string
  readonly events: ReadonlyArray<RouterAgentEvent>
  readonly errorMessage?: string
}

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

/**
 * Renders a batch of router inputs into the JSON prompt sent to the model.
 */
export const renderRouterPrompt = (input: RouterPromptInput): string =>
  input.text ??
  JSON.stringify(
    input.instruction === undefined
      ? { inputs: input.inputs ?? [] }
      : { inputs: input.inputs ?? [], instruction: input.instruction },
    null,
    2
  )

const resolveBuiltinModel = (
  provider: string,
  modelId: string
): Model<Api> | undefined => {
  const model = (
    getBuiltinModel as (
      provider: string,
      modelId: string
    ) => Model<Api> | undefined
  )(provider, modelId)
  return model
}

const assistantText = (message: unknown): string | undefined => {
  if (typeof message !== "object" || message === null) return undefined
  const content = (message as { content?: unknown }).content
  if (!Array.isArray(content)) return undefined
  const text = content
    .filter(
      (part): part is { type: "text"; text: string } =>
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string"
    )
    .map((part) => part.text)
    .join("")
  return text.length > 0 ? text : undefined
}

/** Projects one pi session event into the lightweight normalized shape. */
export const normalizeSessionEvent = (
  event: AgentSessionEvent
): RouterAgentEvent => {
  if (
    event.type === "message_start" ||
    event.type === "message_update" ||
    event.type === "message_end"
  ) {
    const message = event.message as {
      role?: string
      stopReason?: string
      errorMessage?: string
    }
    return {
      type: event.type,
      role: message.role,
      text:
        event.type === "message_end" ? assistantText(event.message) : undefined,
      errorMessage: message.errorMessage,
      raw: event
    }
  }
  if (
    event.type === "tool_execution_start" ||
    event.type === "tool_execution_update" ||
    event.type === "tool_execution_end"
  ) {
    return {
      type: event.type,
      toolName: event.toolName,
      isError: event.type === "tool_execution_end" ? event.isError : undefined,
      raw: event
    }
  }
  if (event.type === "auto_retry_start" || event.type === "compaction_end") {
    return { type: event.type, errorMessage: event.errorMessage, raw: event }
  }
  if (event.type === "auto_retry_end") {
    return { type: event.type, errorMessage: event.finalError, raw: event }
  }
  return { type: event.type, raw: event }
}

interface ActiveRouterSession {
  binding: RouterSessionBinding
  session: AgentSession
  readonly lock: Semaphore.Semaphore
  systemPrompt: string | undefined
  model: ResolveRouterModelInput
  thinkingLevel: ThinkingLevel
  tools: ReadonlyArray<ToolDefinition>
  workingDirectory: string
  sessionDirectory: string
}

/** Default directory configuration for the router runtime layer. */
export interface RouterAgentLayerDefaults {
  readonly workingDirectory?: string
  readonly sessionDirectory?: string
}

const createPiSession = async (input: {
  readonly cwd: string
  readonly sessionDir: string
  readonly systemPrompt: string
  readonly model: Model<Api> | undefined
  readonly thinkingLevel?: ThinkingLevel
  readonly customTools: ReadonlyArray<ToolDefinition>
  readonly resumeFile?: string
}): Promise<AgentSession> => {
  const settingsManager = SettingsManager.inMemory()
  const resourceLoader = new DefaultResourceLoader({
    cwd: input.cwd,
    agentDir: input.cwd,
    settingsManager,
    extensionFactories: [createCodemodeExtension()],
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: input.systemPrompt
  })
  await resourceLoader.reload()
  const sessionManager =
    input.resumeFile === undefined
      ? SessionManager.create(input.cwd, input.sessionDir)
      : SessionManager.open(input.resumeFile, input.sessionDir, input.cwd)
  const { session } = await createAgentSession({
    cwd: input.cwd,
    model: input.model,
    thinkingLevel: input.thinkingLevel,
    noTools: "builtin",
    customTools: [...input.customTools],
    resourceLoader,
    sessionManager,
    settingsManager
  })
  session.setActiveToolsByName([
    "codemode",
    ...input.customTools.map((tool) => tool.name)
  ])
  await session.bindExtensions({})
  return session
}

const makeBinding = (
  logicalId: string,
  channelId: string,
  session: AgentSession,
  operation: string
): RouterSessionBinding => {
  const model = session.model
  if (model === undefined) {
    throw new RouterAgentError({
      operation,
      message: `Router session ${logicalId} has no resolved model`
    })
  }
  return {
    type: "pi-coding-agent",
    id: logicalId,
    channelId,
    runtimeSessionId: session.sessionId,
    journalFilePath: session.sessionFile ?? "",
    modelProvider: model.provider,
    modelId: model.id,
    thinkingLevel: session.thinkingLevel
  }
}

/**
 * Creates the RouterAgent layer.
 *
 * `defaults.workingDirectory` is the neutral cwd of sessions whose start input
 * does not name one (default: the process cwd). `defaults.sessionDirectory`
 * is the root under which pi session journals live (default: a
 * `router-sessions` subdirectory of the working directory). Provider API keys
 * such as `DEEPSEEK_API_KEY` are read from the environment by pi at request
 * time and never logged here.
 */
export const piRouterAgentLayer = (
  defaults: RouterAgentLayerDefaults | string = {}
): Layer.Layer<RouterAgent> => {
  const resolvedDefaults: RouterAgentLayerDefaults =
    typeof defaults === "string"
      ? { workingDirectory: process.cwd(), sessionDirectory: defaults }
      : defaults
  return Layer.suspend(() =>
    Layer.effect(
      RouterAgent,
      Effect.gen(function* () {
        const defaultWorkingDirectory =
          resolvedDefaults.workingDirectory ?? process.cwd()
        const defaultSessionDirectory =
          resolvedDefaults.sessionDirectory ??
          join(defaultWorkingDirectory, "router-sessions")
        const lifecycleLock = yield* Semaphore.make(1)
        const sessions = new Map<string, ActiveRouterSession>()

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const activeSessions = [...sessions.values()]
            sessions.clear()
            yield* Effect.forEach(activeSessions, (active) =>
              Effect.sync(() => active.session.dispose())
            )
          })
        )

        const resolveModel = (
          input: ResolveRouterModelInput,
          operation: string
        ): Effect.Effect<Model<Api>, RouterAgentError> =>
          Effect.suspend(() => {
            const model = resolveBuiltinModel(input.provider, input.modelId)
            return model === undefined
              ? Effect.fail(
                  new RouterAgentError({
                    operation,
                    message: `Model not found in the pi-ai catalog: ${input.provider}/${input.modelId}`
                  })
                )
              : Effect.succeed(model)
          })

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

        const openFreshSession = (
          active: {
            systemPrompt: string | undefined
            model: ResolveRouterModelInput
            thinkingLevel: ThinkingLevel
            tools: ReadonlyArray<ToolDefinition>
            workingDirectory: string
            sessionDirectory: string
          },
          input: {
            systemPrompt?: string
            model?: Model<Api>
            thinkingLevel?: ThinkingLevel
            tools?: ReadonlyArray<ToolDefinition>
          },
          operation: string
        ) =>
          Effect.tryPromise({
            try: () =>
              createPiSession({
                cwd: active.workingDirectory,
                sessionDir: active.sessionDirectory,
                systemPrompt:
                  input.systemPrompt ??
                  active.systemPrompt ??
                  defaultRouterSystemPrompt,
                model: input.model,
                thinkingLevel: input.thinkingLevel ?? active.thinkingLevel,
                customTools: input.tools ?? active.tools
              }),
            catch: routerError(operation)
          })

        const start = Effect.fn("RouterAgent.start")(
          (input: StartRouterSessionInput) =>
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
                const workingDirectory =
                  input.workingDirectory ?? defaultWorkingDirectory
                const sessionDirectory =
                  input.sessionDirectory ?? defaultSessionDirectory
                const session = yield* Effect.tryPromise({
                  try: () =>
                    createPiSession({
                      cwd: workingDirectory,
                      sessionDir: sessionDirectory,
                      systemPrompt:
                        input.systemPrompt ?? defaultRouterSystemPrompt,
                      model,
                      thinkingLevel,
                      customTools: tools
                    }),
                  catch: routerError("start.runtime")
                })
                const binding = yield* Effect.try({
                  try: () =>
                    makeBinding(
                      input.routerSessionId,
                      input.channelId,
                      session,
                      "start"
                    ),
                  catch: routerError("start.binding")
                })
                sessions.set(input.routerSessionId, {
                  binding,
                  session,
                  lock: yield* Semaphore.make(1),
                  systemPrompt: input.systemPrompt,
                  model: modelSelection,
                  thinkingLevel,
                  tools,
                  workingDirectory,
                  sessionDirectory
                })
                return binding
              })
            )
        )

        const resume = Effect.fn("RouterAgent.resume")(
          (input: ResumeRouterSessionInput) =>
            lifecycleLock.withPermit(
              Effect.gen(function* () {
                if (sessions.has(input.routerSessionId)) {
                  return yield* new RouterAgentError({
                    operation: "resume",
                    message: `Router session ${input.routerSessionId} is already active`
                  })
                }
                const tools = [...(input.tools ?? [])]
                const workingDirectory =
                  input.workingDirectory ?? defaultWorkingDirectory
                const sessionDirectory =
                  input.sessionDirectory ?? defaultSessionDirectory
                const session = yield* Effect.tryPromise({
                  try: () =>
                    createPiSession({
                      cwd: workingDirectory,
                      sessionDir: sessionDirectory,
                      systemPrompt:
                        input.systemPrompt ?? defaultRouterSystemPrompt,
                      model: undefined,
                      customTools: tools,
                      resumeFile: input.journalFilePath
                    }),
                  catch: routerError("resume.runtime")
                })
                if (
                  input.expectedRuntimeSessionId !== undefined &&
                  session.sessionId !== input.expectedRuntimeSessionId
                ) {
                  session.dispose()
                  return yield* new RouterAgentError({
                    operation: "resume",
                    message: `Runtime journal ${input.journalFilePath} belongs to session ${session.sessionId}, not ${input.expectedRuntimeSessionId}`
                  })
                }
                const binding = yield* Effect.try({
                  try: () =>
                    makeBinding(
                      input.routerSessionId,
                      input.channelId,
                      session,
                      "resume"
                    ),
                  catch: routerError("resume.binding")
                })
                sessions.set(input.routerSessionId, {
                  binding,
                  session,
                  lock: yield* Semaphore.make(1),
                  systemPrompt: input.systemPrompt,
                  model: {
                    provider: binding.modelProvider,
                    modelId: binding.modelId
                  },
                  thinkingLevel: binding.thinkingLevel,
                  tools,
                  workingDirectory,
                  sessionDirectory
                })
                return binding
              })
            )
        )

        const runExclusive = (
          binding: RouterSessionBinding,
          operation: string,
          text: string
        ): Effect.Effect<RouterPromptResult, RouterAgentError> =>
          Effect.gen(function* () {
            const active = yield* getSession(binding, operation)
            return yield* active.lock.withPermit(
              Effect.gen(function* () {
                yield* ensureCurrent(binding, active, operation)
                return yield* Effect.tryPromise({
                  try: async () => {
                    const collected: RouterAgentEvent[] = []
                    const unsubscribe = active.session.subscribe((event) => {
                      collected.push(normalizeSessionEvent(event))
                    })
                    try {
                      await active.session.prompt(text, {
                        expandPromptTemplates: false,
                        source: "extension"
                      })
                    } finally {
                      unsubscribe()
                    }
                    const errorEvent = collected.find(
                      (event) =>
                        event.type === "message_end" &&
                        event.role === "assistant" &&
                        event.errorMessage !== undefined
                    )
                    return {
                      responseText: active.session.getLastAssistantText() ?? "",
                      events: collected,
                      errorMessage: errorEvent?.errorMessage
                    } satisfies RouterPromptResult
                  },
                  catch: routerError(operation)
                })
              })
            )
          })

        const prompt = Effect.fn("RouterAgent.prompt")(function* (
          binding: RouterSessionBinding,
          input: RouterPromptInput
        ) {
          return yield* runExclusive(
            binding,
            "prompt",
            renderRouterPrompt(input)
          )
        })

        const continueRun = Effect.fn("RouterAgent.continue")(function* (
          binding: RouterSessionBinding
        ) {
          return yield* runExclusive(
            binding,
            "continue",
            "Continue from where the previous run stopped."
          )
        })

        const resetContext = Effect.fn("RouterAgent.resetContext")(function* (
          binding: RouterSessionBinding,
          input: ResetRouterContextInput
        ) {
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
              const systemPrompt = input.systemPrompt ?? active.systemPrompt
              const nextSession = yield* openFreshSession(
                active,
                { systemPrompt, model, thinkingLevel, tools },
                "resetContext.runtime"
              )
              const replace = Effect.gen(function* () {
                active.session.dispose()
                const nextBinding = makeBinding(
                  binding.id,
                  binding.channelId,
                  nextSession,
                  "resetContext"
                )
                active.binding = nextBinding
                active.session = nextSession
                active.systemPrompt = systemPrompt
                active.model = modelSelection
                active.thinkingLevel = thinkingLevel
                active.tools = tools
                sessions.set(binding.id, active)
                return nextBinding
              })
              return yield* replace.pipe(
                Effect.tapError(() => Effect.sync(() => nextSession.dispose()))
              )
            })
          )
        })

        const events = (binding: RouterSessionBinding) =>
          Stream.unwrap(
            getSession(binding, "events").pipe(
              Effect.map((active) =>
                Stream.callback<RouterAgentEvent>(
                  Effect.fn(function* (queue) {
                    yield* Effect.acquireRelease(
                      Effect.sync(() =>
                        active.session.subscribe((event) => {
                          Queue.offerUnsafe(queue, normalizeSessionEvent(event))
                        })
                      ),
                      (unsubscribe) => Effect.sync(() => unsubscribe())
                    )
                  })
                )
              )
            )
          )

        const stop = Effect.fn("RouterAgent.stop")(
          (binding: RouterSessionBinding) =>
            lifecycleLock.withPermit(
              Effect.gen(function* () {
                const active = sessions.get(binding.id)
                if (active === undefined) {
                  return yield* new RouterAgentError({
                    operation: "stop",
                    message: `Router session ${binding.id} is not active`
                  })
                }
                sessions.delete(binding.id)
                yield* Effect.try({
                  try: () => active.session.dispose(),
                  catch: routerError("stop.dispose")
                })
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
  )
}

/**
 * Effect service for logical Router Agent sessions backed by pi-coding-agent.
 *
 * Each logical session is one pi `AgentSession` with all built-in filesystem
 * and shell tools disabled, no project resources, and exactly one inline
 * codemode extension. The session journal is the pi session file; crash
 * recovery resumes the same file. SessionLogs projection and memory
 * persistence are TODO: the raw journal is the only durable record for now.
 */
export class RouterAgent extends Context.Service<
  RouterAgent,
  {
    /**
     * Creates and activates one fresh logical router session.
     *
     * The effect fails when `routerSessionId` is already active, the model is
     * unknown, or session construction fails.
     */
    start(
      input: StartRouterSessionInput
    ): Effect.Effect<RouterSessionBinding, RouterAgentError>
    /**
     * Reconstructs one logical router session from an existing pi session file.
     *
     * The journal's model and thinking level are authoritative. Use `continue`
     * when inspection shows that the transcript ends in a user or tool-result
     * message after a crash.
     */
    resume(
      input: ResumeRouterSessionInput
    ): Effect.Effect<RouterSessionBinding, RouterAgentError>
    /**
     * Sends one rendered input batch to the active session.
     *
     * Runs are serialized per logical session. Events are collected only for
     * the duration of this call; use `events` for continuous observation.
     */
    prompt(
      binding: RouterSessionBinding,
      input: RouterPromptInput
    ): Effect.Effect<RouterPromptResult, RouterAgentError>
    /**
     * Continues generation after a crash.
     *
     * pi-coding-agent exposes no public bare-continue operation, so this sends
     * a fixed continuation instruction as one serialized run; the journaled
     * transcript provides the interrupted context.
     */
    continue(
      binding: RouterSessionBinding
    ): Effect.Effect<RouterPromptResult, RouterAgentError>
    /**
     * Replaces the active session with a fresh journaled session.
     *
     * The supplied system prompt is the complete initial memory of the new
     * session. The old journal file is closed and left intact.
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
     * Disposes the active session and removes the logical binding.
     *
     * Disposal closes but never deletes the active journal.
     */
    stop(binding: RouterSessionBinding): Effect.Effect<void, RouterAgentError>
  }
>()("dstag/router-agent/RouterAgent") {
  /** Router service layer with process-default directories. */
  static readonly layer: Layer.Layer<RouterAgent> = piRouterAgentLayer()
}
