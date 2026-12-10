import type {
  AgentEvent,
  AgentInitialState,
  AgentMessage,
  AgentState,
  AgentTool,
  StreamFn,
  ThinkingLevel
} from "@earendil-works/pi-agent-core"
import { Agent } from "@earendil-works/pi-agent-core"
import type { Api, Model } from "@earendil-works/pi-ai"
import {
  createInitialSystemMessage,
  toToolDeclaration
} from "@earendil-works/pi-ai"
import { Context, Effect, Layer, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { projectRuntimeJournalEntries } from "./RuntimeJournal.js"
import type {
  RuntimeJournal,
  RuntimeJournalEntry,
  RuntimeJournalEntryPayload
} from "./RuntimeJournal.js"
import { RuntimeJournalStore } from "./RuntimeJournal.js"

/** A model resolution supplied by the Router binding layer. */
export interface RuntimeModelBinding {
  readonly model: Model<Api>
  readonly streamFn: StreamFn
}

/** Caller-controlled memory used to bootstrap a fresh RuntimeSession. */
export interface RuntimeMemoryBootstrap {
  readonly systemPrompt?: string
  readonly messages?: ReadonlyArray<AgentMessage>
}

/**
 * Selects fresh journal creation or exact resume from an existing journal.
 *
 * Fresh creation writes a new journal. Resume reopens that journal without
 * compacting, summarizing, reordering, or otherwise rewriting its committed
 * entries.
 */
export type RuntimeSessionLifecycle =
  | {
      readonly mode: "fresh"
      readonly runtimeSessionId?: string
      readonly memory?: RuntimeMemoryBootstrap
    }
  | {
      readonly mode: "resume"
      readonly journalFilePath: string
      readonly expectedRuntimeSessionId?: string
    }

/**
 * RuntimeSession creation input.
 *
 * `thinkingLevel` applies to fresh sessions. Exact resume uses the thinking
 * level committed in the journal. `tools` are executable runtime tools; their
 * declarations are represented in the transcript when a run starts.
 */
export interface CreateRuntimeSessionInput {
  readonly lifecycle: RuntimeSessionLifecycle
  readonly model: RuntimeModelBinding
  readonly thinkingLevel?: ThinkingLevel
  readonly tools?: ReadonlyArray<AgentTool>
}

/** Input for read-only inspection of one RuntimeSession journal. */
export interface InspectRuntimeSessionInput {
  readonly filePath: string
  readonly expectedRuntimeSessionId?: string
}

/** Runtime event exposed to Router orchestration. */
export interface RuntimeSessionEvent {
  readonly type: AgentEvent["type"]
  readonly raw: AgentEvent
  readonly textDelta?: string | undefined
  readonly messageRole?: AgentMessage["role"] | undefined
  readonly toolName?: string | undefined
  readonly toolCallId?: string | undefined
  readonly isError?: boolean | undefined
  readonly errorMessage?: string | undefined
  readonly aborted?: boolean | undefined
}

/** Result of one serialized RuntimeSession run. */
export interface RuntimePromptResult {
  readonly events: ReadonlyArray<RuntimeSessionEvent>
  readonly responseText: string
  readonly errorMessage?: string | undefined
}

/**
 * Promise-native running RuntimeSession.
 *
 * Prompts and continuations are serialized. Abort affects the active
 * generation only. Dispose aborts active work, clears queued turns, waits for
 * agent settlement, stops event capture, and closes the journal without
 * deleting it. `continue` resumes generation when the reconstructed transcript
 * ends in a user or tool-result message, which is the exact crash-recovery
 * path for a journal committed at a safe message boundary.
 */
export interface RuntimeSessionClient {
  readonly runtimeSessionId: string
  readonly journalFilePath: string
  readonly toolsEnabled: boolean
  messages(): ReadonlyArray<AgentMessage>
  prompt(
    input: string | AgentMessage | ReadonlyArray<AgentMessage>
  ): Promise<RuntimePromptResult>
  continue(): Promise<RuntimePromptResult>
  subscribe(listener: (event: RuntimeSessionEvent) => void): () => void
  abort(): void
  waitForIdle(): Promise<void>
  dispose(): Promise<void>
}

/** Structural seam around pi-agent-core used by tests. */
export interface RuntimeAgentClient {
  readonly state: AgentState
  prompt(input: string | AgentMessage | Array<AgentMessage>): Promise<void>
  continue(): Promise<void>
  subscribe(listener: (event: AgentEvent) => void | Promise<void>): () => void
  abort(): void
  clearAllQueues(): void
  waitForIdle(): Promise<void>
}

/** Input for constructing a pi-agent-core runtime agent. */
export interface CreateRuntimeAgentInput {
  readonly initialState: AgentInitialState
  readonly streamFn: StreamFn
  readonly sessionId: string
}

/** A RuntimeSession construction, reconstruction, or lifecycle failure. */
export class RuntimeSessionError extends Schema.TaggedError<RuntimeSessionError>()(
  "RuntimeSessionError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const runtimeSessionError = (operation: string) => (cause: unknown) =>
  new RuntimeSessionError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

/** Effect service for constructing runtime agents. */
export class RuntimeAgentFactory extends Context.Service<
  RuntimeAgentFactory,
  {
    create(
      input: CreateRuntimeAgentInput
    ): Effect.Effect<RuntimeAgentClient, RuntimeSessionError>
  }
>()("ds-tag/agents-router/RuntimeAgentFactory") {
  /** Constructs pi-agent-core agents with caller-supplied streaming. */
  static readonly layer: Layer.Layer<RuntimeAgentFactory> = Layer.succeed(
    RuntimeAgentFactory,
    RuntimeAgentFactory.of({
      create: Effect.fn("RuntimeAgentFactory.create")((input) =>
        Effect.try({
          try: () =>
            new Agent({
              initialState: input.initialState,
              streamFn: input.streamFn,
              sessionId: input.sessionId
            }),
          catch: runtimeSessionError("agent.create")
        })
      )
    })
  )
}

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const assistantMessageError = (
  message: AgentMessage | undefined
): string | undefined =>
  message?.role === "assistant" ? message.errorMessage : undefined

const assistantMessageAborted = (
  message: AgentMessage | undefined
): boolean | undefined =>
  message?.role === "assistant" ? message.stopReason === "aborted" : undefined

const assistantMessageIsError = (
  message: AgentMessage | undefined
): boolean | undefined =>
  message?.role === "assistant"
    ? message.stopReason === "error" || message.errorMessage !== undefined
    : undefined

const messageText = (message: AgentMessage | undefined): string => {
  if (message?.role !== "assistant") return ""
  return message.content
    .filter((content) => content.type === "text")
    .map((content) => content.text)
    .join("")
}

const latestAssistantMessage = (
  messages: ReadonlyArray<AgentMessage>
): AgentMessage | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message?.role === "assistant") return message
  }
  return undefined
}

const latestErrorMessage = (
  messages: ReadonlyArray<AgentMessage>
): string | undefined => {
  const assistant = latestAssistantMessage(messages)
  return assistantMessageError(assistant)
}

const messageFailureFields = (message: AgentMessage) => ({
  errorMessage: assistantMessageError(message),
  aborted: assistantMessageAborted(message),
  isError: assistantMessageIsError(message)
})

const normalizeAgentEvent = (event: AgentEvent): RuntimeSessionEvent => {
  const base: RuntimeSessionEvent = { type: event.type, raw: event }
  switch (event.type) {
    case "message_start":
    case "message_end":
      return {
        ...base,
        messageRole: event.message.role,
        ...messageFailureFields(event.message)
      }
    case "message_update":
      return {
        ...base,
        messageRole: event.message.role,
        textDelta:
          event.assistantMessageEvent.type === "text_delta"
            ? event.assistantMessageEvent.delta
            : undefined,
        ...messageFailureFields(event.message)
      }
    case "turn_end":
      return {
        ...base,
        messageRole: event.message.role,
        ...messageFailureFields(event.message)
      }
    case "tool_execution_start":
    case "tool_execution_update":
      return {
        ...base,
        toolName: event.toolName,
        toolCallId: event.toolCallId
      }
    case "tool_execution_end":
      return {
        ...base,
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        isError: event.isError
      }
    case "agent_end": {
      const assistant = latestAssistantMessage(event.messages)
      return {
        ...base,
        errorMessage: assistantMessageError(assistant),
        aborted: assistantMessageAborted(assistant),
        isError: assistantMessageIsError(assistant)
      }
    }
    default:
      return base
  }
}

const initialMessages = (
  memory: RuntimeMemoryBootstrap | undefined,
  tools: ReadonlyArray<AgentTool>
): Array<AgentMessage> => {
  const supplied = [...(memory?.messages ?? [])]
  const initialMessage = createInitialSystemMessage(
    memory?.systemPrompt,
    tools.length === 0
      ? undefined
      : tools.map((tool) => toToolDeclaration(tool))
  )
  const messages =
    supplied[0]?.role === "system" || initialMessage === undefined
      ? supplied
      : [initialMessage, ...supplied]
  return messages.map((message) => cloneJson(message))
}

class JournalRuntimeSession implements RuntimeSessionClient {
  private readonly listeners = new Set<(event: RuntimeSessionEvent) => void>()
  private readonly unsubscribeAgent: () => void
  private runQueue: Promise<void> = Promise.resolve()
  private disposed = false
  private disposePromise: Promise<void> | undefined
  private persistenceFailure: unknown
  private hasPersistenceFailure = false

  constructor(
    private readonly journal: RuntimeJournal,
    private readonly agent: RuntimeAgentClient
  ) {
    this.unsubscribeAgent = this.agent.subscribe(async (event) => {
      if (event.type === "message_end") {
        try {
          await this.journal.append({ type: "message", message: event.message })
        } catch (error) {
          this.persistenceFailure = error
          this.hasPersistenceFailure = true
          this.agent.abort()
          throw error
        }
      }
      const normalized = normalizeAgentEvent(event)
      for (const listener of this.listeners) {
        try {
          listener(normalized)
        } catch {
          void 0
        }
      }
    })
  }

  get runtimeSessionId(): string {
    return this.journal.header.id
  }

  get journalFilePath(): string {
    return this.journal.filePath
  }

  get toolsEnabled(): boolean {
    return this.agent.state.tools.length > 0
  }

  messages(): ReadonlyArray<AgentMessage> {
    return [...this.agent.state.messages]
  }

  prompt(
    input: string | AgentMessage | ReadonlyArray<AgentMessage>
  ): Promise<RuntimePromptResult> {
    return this.runExclusive(() =>
      this.agent.prompt(input as string | AgentMessage | Array<AgentMessage>)
    )
  }

  continue(): Promise<RuntimePromptResult> {
    return this.runExclusive(() => this.agent.continue())
  }

  subscribe(listener: (event: RuntimeSessionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  abort(): void {
    this.agent.abort()
  }

  waitForIdle(): Promise<void> {
    return this.runQueue.then(() => this.agent.waitForIdle())
  }

  dispose(): Promise<void> {
    this.disposePromise ??= this.disposeNow()
    return this.disposePromise
  }

  private runExclusive(run: () => Promise<void>): Promise<RuntimePromptResult> {
    if (this.disposed) {
      return Promise.reject(new Error("RuntimeSession is disposed"))
    }
    if (this.hasPersistenceFailure) {
      return Promise.reject(this.persistenceFailure)
    }
    const operation = this.runQueue.then(async () => {
      if (this.disposed) throw new Error("RuntimeSession is disposed")
      if (this.hasPersistenceFailure) throw this.persistenceFailure
      const events: Array<RuntimeSessionEvent> = []
      const unsubscribeCollector = this.agent.subscribe((event) => {
        events.push(normalizeAgentEvent(event))
      })
      try {
        await run()
      } finally {
        unsubscribeCollector()
      }
      if (this.hasPersistenceFailure) throw this.persistenceFailure
      const messages = this.agent.state.messages
      const assistant = latestAssistantMessage(messages)
      return {
        events,
        responseText: messageText(assistant),
        errorMessage:
          assistantMessageError(assistant) ?? latestErrorMessage(messages)
      } satisfies RuntimePromptResult
    })
    this.runQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  private async disposeNow(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.agent.clearAllQueues()
    this.agent.abort()
    await this.runQueue
    await this.agent.waitForIdle()
    this.unsubscribeAgent()
    this.listeners.clear()
    await this.journal.close()
  }
}

/** Read-only exact projection of a RuntimeSession journal. */
export interface RuntimeSessionSnapshot {
  readonly runtimeSessionId: string
  readonly journalFilePath: string
  readonly entries: ReadonlyArray<RuntimeJournalEntry>
  readonly messages: ReadonlyArray<AgentMessage>
  readonly model?:
    | {
        readonly provider: string
        readonly modelId: string
      }
    | undefined
  readonly thinkingLevel?: ThinkingLevel | undefined
  readonly ignoredTrailingBytes: number
}

/** Effect service for creating, inspecting, and resuming journaled RuntimeSessions. */
export class RuntimeSessionFactory extends Context.Service<
  RuntimeSessionFactory,
  {
    create(
      input: CreateRuntimeSessionInput
    ): Effect.Effect<RuntimeSessionClient, RuntimeSessionError>
    inspect(
      input: InspectRuntimeSessionInput
    ): Effect.Effect<RuntimeSessionSnapshot, RuntimeSessionError>
  }
>()("ds-tag/agents-router/RuntimeSessionFactory") {
  /**
   * Creates RuntimeSessions backed by RuntimeJournalStore and RuntimeAgentFactory.
   *
   * Fresh sessions append settings and caller-controlled bootstrap messages
   * before the agent is constructed. Resumed sessions replay the journal and
   * fail when the supplied model binding does not identify the journaled model.
   */
  static readonly layer: Layer.Layer<
    RuntimeSessionFactory,
    never,
    RuntimeAgentFactory | RuntimeJournalStore
  > = Layer.effect(
    RuntimeSessionFactory,
    Effect.gen(function* () {
      const agentFactory = yield* RuntimeAgentFactory
      const journalStore = yield* RuntimeJournalStore

      const appendEntry = (
        journal: RuntimeJournal,
        payload: RuntimeJournalEntryPayload,
        operation: string
      ): Effect.Effect<RuntimeJournalEntry, RuntimeSessionError> =>
        Effect.tryPromise({
          try: () => journal.append(payload),
          catch: runtimeSessionError(operation)
        })

      const appendRuntimeSettings = (
        journal: RuntimeJournal,
        input: CreateRuntimeSessionInput
      ): Effect.Effect<void, RuntimeSessionError> =>
        Effect.gen(function* () {
          yield* appendEntry(
            journal,
            {
              type: "model_change",
              provider: input.model.model.provider,
              modelId: input.model.model.id
            },
            "journal.model"
          )
          yield* appendEntry(
            journal,
            {
              type: "thinking_level_change",
              thinkingLevel: input.thinkingLevel ?? "off"
            },
            "journal.thinking"
          )
        })

      const closeBestEffort = (journal: RuntimeJournal) =>
        Effect.ignore(Effect.promise(() => journal.close()))

      return RuntimeSessionFactory.of({
        create: Effect.fn("RuntimeSessionFactory.create")((input) =>
          Effect.gen(function* () {
            const tools = [...(input.tools ?? [])]
            if (input.lifecycle.mode === "fresh") {
              const memory = input.lifecycle.memory
              const runtimeSessionId =
                input.lifecycle.runtimeSessionId ?? randomUUID()
              const journal = yield* journalStore
                .create({ runtimeSessionId })
                .pipe(Effect.mapError(runtimeSessionError("journal.create")))
              const build = Effect.gen(function* () {
                yield* appendRuntimeSettings(journal, input)
                const memoryMessages = initialMessages(memory, tools)
                for (const message of memoryMessages) {
                  yield* appendEntry(
                    journal,
                    { type: "message", message },
                    "journal.bootstrap"
                  )
                }
                const agent = yield* agentFactory.create({
                  initialState: {
                    messages: memoryMessages.map((message) =>
                      cloneJson(message)
                    ),
                    model: input.model.model,
                    thinkingLevel: input.thinkingLevel ?? "off",
                    tools
                  },
                  streamFn: input.model.streamFn,
                  sessionId: journal.header.id
                })
                return new JournalRuntimeSession(journal, agent)
              })
              return yield* build.pipe(
                Effect.tapError(() => closeBestEffort(journal))
              )
            }

            const journalFilePath = input.lifecycle.journalFilePath
            const journal = yield* journalStore
              .open({
                filePath: journalFilePath,
                expectedRuntimeSessionId:
                  input.lifecycle.expectedRuntimeSessionId
              })
              .pipe(Effect.mapError(runtimeSessionError("journal.open")))
            const build = Effect.gen(function* () {
              const state = projectRuntimeJournalEntries(journal.entries())
              if (state.model === undefined) {
                return yield* new RuntimeSessionError({
                  operation: "journal.resume",
                  message: `Runtime journal ${journalFilePath} does not contain a model selection`
                })
              }
              if (
                state.model.provider !== input.model.model.provider ||
                state.model.modelId !== input.model.model.id
              ) {
                return yield* new RuntimeSessionError({
                  operation: "journal.resume",
                  message:
                    `Runtime journal uses ${state.model.provider}/${state.model.modelId}, ` +
                    `not ${input.model.model.provider}/${input.model.model.id}`
                })
              }
              const agent = yield* agentFactory.create({
                initialState: {
                  messages: state.messages.map((message) => cloneJson(message)),
                  model: input.model.model,
                  thinkingLevel: state.thinkingLevel ?? "off",
                  tools
                },
                streamFn: input.model.streamFn,
                sessionId: journal.header.id
              })
              return new JournalRuntimeSession(journal, agent)
            })
            return yield* build.pipe(
              Effect.tapError(() => closeBestEffort(journal))
            )
          })
        ),
        inspect: Effect.fn("RuntimeSessionFactory.inspect")((input) =>
          journalStore
            .inspect({
              filePath: input.filePath,
              expectedRuntimeSessionId: input.expectedRuntimeSessionId
            })
            .pipe(
              Effect.mapError(runtimeSessionError("journal.inspect")),
              Effect.map(
                (inspection) =>
                  ({
                    runtimeSessionId: inspection.header.id,
                    journalFilePath: inspection.filePath,
                    entries: inspection.entries,
                    messages: inspection.state.messages,
                    model: inspection.state.model,
                    thinkingLevel: inspection.state.thinkingLevel,
                    ignoredTrailingBytes: inspection.ignoredTrailingBytes
                  }) satisfies RuntimeSessionSnapshot
              )
            )
        )
      })
    })
  )
}
