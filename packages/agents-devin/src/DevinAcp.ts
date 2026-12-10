import {
  WorkerAgent,
  WorkerAgentError,
  type SchedulerInput,
  type StartWorkerAssignment,
  type WorkerBinding,
  type WorkerMessage,
  type WorkerObservation,
  type WorkerReport,
  type WorkerStatus
} from "@ds-tag/agents-scheduler"
import { NodeServices } from "@effect/platform-node"
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Predicate,
  Queue,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

const defaultCommand = "devin"
const defaultArgs: ReadonlyArray<string> = ["acp", "--cloud"]
const defaultModel = "devin-swe21-high"
const defaultRequestTimeout = Duration.seconds(60)
const defaultTerminateTimeout = Duration.seconds(15)
const maxBufferedEvents = 2000
const maxAgentText = 200_000

/** A JSON-RPC notification emitted by the ACP agent, without an `id`. */
export interface DevinAcpNotification {
  readonly method: string
  readonly params?: unknown
}

/** Handle for a dispatched JSON-RPC request whose response is still pending. */
export interface DevinAcpRequestHandle {
  /**
   * Await the response.
   *
   * Runs at most once per dispatch — concurrent awaits observe the same
   * outcome. Fails with `DevinAcpError` when the request errors, the
   * connection dies first, or the fiber is interrupted.
   */
  readonly await: Effect.Effect<unknown, DevinAcpError>
}

/** One JSON-RPC session against a `devin acp` (or compatible) endpoint. */
export interface DevinAcpConnection {
  /**
   * Write a JSON-RPC request and return once it has been dispatched.
   *
   * Use `handle.await` to observe the response later; serializing the write
   * keeps concurrent requests in call order on the wire.
   */
  readonly send: (
    method: string,
    params?: unknown
  ) => Effect.Effect<DevinAcpRequestHandle, DevinAcpError>
  /**
   * `send` plus `await` in one call.
   *
   * Fails with `DevinAcpError` on transport errors, JSON-RPC errors, or when
   * `options.timeout` elapses. Omit `timeout` for long-running methods such as
   * `session/prompt`.
   */
  readonly request: (
    method: string,
    params?: unknown,
    options?: { readonly timeout?: Duration.Input }
  ) => Effect.Effect<unknown, DevinAcpError>
  /** Send a JSON-RPC notification that expects no response. */
  readonly notify: (
    method: string,
    params?: unknown
  ) => Effect.Effect<void, DevinAcpError>
  /** Notifications sent by the agent; consumed by the session pump. */
  readonly updates: Queue.Dequeue<DevinAcpNotification>
  /** Close the transport and release its resources. */
  readonly close: Effect.Effect<void>
}

/**
 * Factory that opens a fresh `DevinAcpConnection`.
 *
 * The returned effect requires a `Scope` that owns the connection's lifetime;
 * closing the scope must release the underlying transport (child process or
 * socket). Test fakes implement this interface to avoid spawning processes.
 */
export type DevinAcpConnector = () => Effect.Effect<
  DevinAcpConnection,
  DevinAcpError,
  Scope.Scope
>

export class DevinAcpError extends Schema.TaggedError<DevinAcpError>()(
  "DevinAcpError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const acpError =
  (operation: string) =>
  (cause: unknown): DevinAcpError =>
    new DevinAcpError({
      operation,
      message: cause instanceof Error ? cause.message : String(cause),
      cause
    })

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  Predicate.isObject(value) ? (value as Record<string, unknown>) : undefined

const encoder = new TextEncoder()

export interface DevinAcpStdioOptions {
  readonly command?: string
  readonly args?: ReadonlyArray<string>
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string>>
}

/**
 * Build a `DevinAcpConnector` that spawns `devin acp --cloud` per session and
 * speaks newline-delimited JSON-RPC over its stdio.
 *
 * Agent-to-client requests are answered inline: `session/request_permission`
 * auto-selects the first `allow*` option, everything else gets `-32601`.
 * The cloud session itself is unaffected by local permission handling.
 */
export const devinAcpStdioConnector = (
  options: DevinAcpStdioOptions = {}
): Effect.Effect<
  DevinAcpConnector,
  never,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const command = options.command ?? defaultCommand
    const args = options.args ?? defaultArgs

    return () =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope
        const stdin = yield* Queue.unbounded<Uint8Array>()
        const updates = yield* Queue.unbounded<DevinAcpNotification>()
        const nextId = yield* Ref.make(0)
        const closedRef = yield* Ref.make(false)
        const stderrTail = yield* Ref.make<ReadonlyArray<string>>([])
        const pending = new Map<
          string | number,
          Deferred.Deferred<unknown, DevinAcpError>
        >()

        const handle = yield* spawner
          .spawn(
            ChildProcess.make(command, [...args], {
              cwd: options.cwd,
              env: options.env,
              extendEnv: true,
              stdin: Stream.fromQueue(stdin),
              stderr: "pipe"
            })
          )
          .pipe(Effect.mapError(acpError("spawn")))

        const write = (message: Record<string, unknown>) =>
          Effect.flatMap(
            Queue.offer(stdin, encoder.encode(JSON.stringify(message) + "\n")),
            (accepted) =>
              accepted
                ? Effect.void
                : new DevinAcpError({
                    operation: "write",
                    message: "devin acp stdin is closed"
                  })
          )

        const markClosed = (error?: DevinAcpError) =>
          Effect.gen(function* () {
            const wasClosed = yield* Ref.getAndSet(closedRef, true)
            if (wasClosed) return
            const failure =
              error ??
              new DevinAcpError({
                operation: "connection",
                message: "devin acp connection closed"
              })
            for (const [, deferred] of pending) {
              Deferred.doneUnsafe(deferred, Effect.fail(failure))
            }
            pending.clear()
            yield* Effect.ignore(Queue.shutdown(stdin))
            yield* Effect.ignore(Queue.shutdown(updates))
          })

        const processError = (error: DevinAcpError) =>
          Effect.flatMap(Ref.get(stderrTail), (tail) =>
            markClosed(
              tail.length > 0
                ? new DevinAcpError({
                    operation: error.operation,
                    message: `${error.message}; stderr: ${tail.join("\n").slice(-1000)}`,
                    cause: error
                  })
                : error
            )
          )

        const answerAgentRequest = (
          id: unknown,
          method: unknown,
          params: unknown
        ) => {
          if (method === "session/request_permission") {
            const options = asRecord(params)
            const choices = Array.isArray(options?.options)
              ? options.options
              : []
            const allow = choices.find(
              (choice) =>
                Predicate.isString(asRecord(choice)?.kind) &&
                (asRecord(choice)?.kind as string).startsWith("allow")
            )
            const selected =
              asRecord(allow) ??
              choices.map(asRecord).find(Predicate.isNotUndefined)
            return Predicate.isString(selected?.optionId)
              ? write({
                  jsonrpc: "2.0",
                  id,
                  result: {
                    outcome: {
                      outcome: "selected",
                      optionId: selected.optionId
                    }
                  }
                })
              : write({
                  jsonrpc: "2.0",
                  id,
                  result: { outcome: { outcome: "cancelled" } }
                })
          }
          return write({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32601,
              message: `ds-tag does not implement client method ${String(method)}`
            }
          })
        }

        const dispatchLine = Effect.fnUntraced(function* (line: string) {
          const parsed = yield* Effect.try({
            try: () => JSON.parse(line) as Record<string, unknown>,
            catch: (cause) => cause
          }).pipe(
            Effect.tapError((cause) =>
              Effect.logDebug("ignoring non-JSON line from devin acp", {
                line: line.slice(0, 200),
                cause
              })
            ),
            Effect.option
          )
          const message =
            parsed._tag === "Some" ? asRecord(parsed.value) : undefined
          if (message === undefined) return
          if ("method" in message && "id" in message) {
            yield* answerAgentRequest(
              message.id,
              message.method,
              message.params
            )
            return
          }
          if ("method" in message) {
            Queue.offerUnsafe(updates, {
              method: String(message.method),
              params: message.params
            })
            return
          }
          if ("id" in message) {
            const deferred = pending.get(message.id as string | number)
            if (deferred === undefined) return
            pending.delete(message.id as string | number)
            const error = asRecord(message.error)
            if (error !== undefined) {
              Deferred.doneUnsafe(
                deferred,
                Effect.fail(
                  new DevinAcpError({
                    operation: "request",
                    message: Predicate.isString(error.message)
                      ? error.message
                      : JSON.stringify(error)
                  })
                )
              )
            } else {
              Deferred.doneUnsafe(deferred, Effect.succeed(message.result))
            }
          }
        })

        yield* Effect.forkScoped(
          Effect.gen(function* () {
            yield* handle.stdout
              .pipe(
                Stream.decodeText(),
                Stream.splitLines,
                Stream.runForEach(dispatchLine)
              )
              .pipe(
                Effect.catch((cause) => processError(acpError("stdout")(cause)))
              )
            yield* markClosed()
          })
        )

        yield* Effect.forkScoped(
          handle.stderr.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.runForEach((line) =>
              Ref.update(stderrTail, (tail) => [...tail.slice(-19), line])
            ),
            Effect.catch(() => Effect.void)
          )
        )

        yield* Effect.forkScoped(
          handle.exitCode.pipe(
            Effect.flatMap((code) =>
              processError(
                new DevinAcpError({
                  operation: "process",
                  message: `devin acp exited with code ${code}`
                })
              )
            ),
            Effect.catch((cause) => processError(acpError("exitCode")(cause)))
          )
        )

        const send: DevinAcpConnection["send"] = (method, params) =>
          Effect.gen(function* () {
            if (yield* Ref.get(closedRef)) {
              return yield* new DevinAcpError({
                operation: method,
                message: "devin acp connection is closed"
              })
            }
            const id = yield* Ref.updateAndGet(nextId, (n) => n + 1)
            const deferred = Deferred.makeUnsafe<unknown, DevinAcpError>()
            pending.set(id, deferred)
            yield* write({ jsonrpc: "2.0", id, method, params }).pipe(
              Effect.onError(() => Effect.sync(() => pending.delete(id)))
            )
            const awaiting = Deferred.await(deferred).pipe(
              Effect.ensuring(Effect.sync(() => pending.delete(id)))
            )
            return { await: awaiting }
          })

        const request: DevinAcpConnection["request"] = (
          method,
          params,
          requestOptions
        ) =>
          Effect.gen(function* () {
            const handle_ = yield* send(method, params)
            if (requestOptions?.timeout === undefined) {
              return yield* handle_.await
            }
            const outcome = yield* Effect.timeoutOption(
              handle_.await,
              requestOptions.timeout
            )
            if (outcome._tag === "Some") {
              return outcome.value
            }
            return yield* new DevinAcpError({
              operation: method,
              message: `${method} did not respond within ${Duration.format(
                Duration.millis(Duration.toMillis(requestOptions.timeout))
              )}`
            })
          })

        const notify: DevinAcpConnection["notify"] = (method, params) =>
          write({ jsonrpc: "2.0", method, params })

        yield* Scope.addFinalizer(
          scope,
          markClosed(
            new DevinAcpError({
              operation: "connection",
              message: "devin acp scope closed"
            })
          )
        )

        return {
          send,
          request,
          notify,
          updates,
          close: markClosed()
        } satisfies DevinAcpConnection
      })
  })

const WorkerReportSchema = Schema.Struct({
  state: Schema.Literals([
    "progress",
    "waiting",
    "ready",
    "blocked",
    "failed",
    "dropped"
  ]),
  summary: Schema.String,
  question: Schema.optional(Schema.NullOr(Schema.String)),
  askedBy: Schema.optional(Schema.String),
  answers: Schema.optional(Schema.String)
})

const isWorkerReport = Schema.is(WorkerReportSchema)

const workerReportBlock = /<worker-report>\s*(\{[\s\S]*?)\s*<\/worker-report>/g

/**
 * Extract the last `<worker-report>{...}</worker-report>` JSON block from
 * accumulated agent message text.
 *
 * Free Devin sessions do not support structured output, so workers report
 * durable status through this delimited convention. Returns `undefined` when
 * no valid block exists.
 */
export const parseAcpWorkerReport = (
  text: string
): WorkerReport | undefined => {
  let last: string | undefined
  for (const match of text.matchAll(workerReportBlock)) {
    last = match[1]
  }
  if (last === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(last)
    return isWorkerReport(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

const cliModelAliases: Readonly<Record<string, string>> = {
  "swe-2-1-low": "devin-swe21-low",
  "swe-2-1-medium": "devin-swe21-medium",
  "swe-2-1-high": "devin-swe21-high",
  "swe-2-1-xhigh": "devin-swe21-xhigh",
  "swe-2-1-max": "devin-swe21-max",
  "swe-2-1-lightning-low": "devin-swe21-lightning-low",
  "swe-2-1-lightning-medium": "devin-swe21-lightning-medium",
  "swe-2-1-lightning-high": "devin-swe21-lightning-high",
  "swe-2-1-lightning-xhigh": "devin-swe21-lightning-xhigh",
  "swe-2-1-lightning-max": "devin-swe21-lightning-max"
}

/**
 * Map a `devin` CLI model name such as `swe-2-1-high` onto the ACP
 * `devin_version` config option value (`devin-swe21-high`). Values that are
 * already ACP identifiers pass through unchanged.
 */
export const normalizeAcpModel = (model: string): string =>
  cliModelAliases[model] ?? model

export interface DevinAcpConfig {
  /** `devin` binary to spawn; defaults to `devin` on `PATH`. */
  readonly command?: string
  /** Arguments for the ACP server; defaults to `["acp", "--cloud"]`. */
  readonly args?: ReadonlyArray<string>
  /** Working directory reported in `session/new`; defaults to `process.cwd()`. */
  readonly cwd?: string
  /** Extra environment for the spawned process. */
  readonly env?: Readonly<Record<string, string>>
  /**
   * ACP `devin_version` value or CLI model alias. Defaults to
   * `devin-swe21-high`, which selects the free SWE-2.1 High model.
   */
  readonly model?: string
  /** Devin organization id; applied to the `org_id` config option when set. */
  readonly orgId?: string
  /** Repository (`owner/name`) to bind via the `repos` config option. */
  readonly repos?: ReadonlyArray<string>
  /** Persona slug applied via the `persona_slug` config option. */
  readonly personaSlug?: string
  /** Devin box platform (`linux`, `macos`, `windows`). */
  readonly platform?: string
  /** Timeout for control requests; prompts are never timed out. */
  readonly requestTimeout?: Duration.Input
  /** Timeout for the best-effort `session/close` on terminate. */
  readonly terminateTimeout?: Duration.Input
  /**
   * Transport override. When set, `command`/`args`/`env` are ignored and no
   * child process is spawned — used by tests to inject a fake ACP endpoint.
   */
  readonly connector?: DevinAcpConnector
}

const DevinAcpWorkerOptionsSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  orgId: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(Schema.String)),
  personaSlug: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String)
})

const decodeDevinAcpWorkerOptions = Schema.decodeUnknownEffect(
  DevinAcpWorkerOptionsSchema
)

interface BufferedEvent {
  readonly seq: number
  readonly eventId: string
  readonly createdAt: number
  readonly update: Record<string, unknown>
  readonly message?: WorkerMessage
}

interface AcpSessionState {
  readonly events: ReadonlyArray<BufferedEvent>
  readonly seq: number
  readonly agentText: string
  readonly report?: WorkerReport
  readonly sessionStatus?: string
  readonly stopReason?: string
  readonly promptPending: number
  readonly turnError?: string
  readonly connected: boolean
  readonly raw?: unknown
}

interface AcpSession {
  readonly sessionId: string
  readonly scope: Scope.Closeable
  readonly connection: DevinAcpConnection
  readonly state: Ref.Ref<AcpSessionState>
}

const emptySessionState = (raw?: unknown): AcpSessionState => ({
  events: [],
  seq: 0,
  agentText: "",
  promptPending: 0,
  connected: true,
  raw
})

const renderInput = (input: SchedulerInput) => {
  const labels = [
    `id=${input.id}`,
    `kind=${input.kind}`,
    input.human ? "human" : undefined,
    input.context ? "context" : undefined
  ]
    .filter((label) => label !== undefined)
    .join(" ")
  return `<input ${labels}>\n${input.text}\n</input>`
}

/**
 * Render the assignment prompt for ACP sessions. Unlike the REST adapter it
 * instructs the worker to report status through a `<worker-report>` JSON
 * block, because free Devin sessions cannot use `structured_output`.
 */
export const renderAcpAssignmentPrompt = (
  input: StartWorkerAssignment
): string => {
  const inputs = input.inputs.map(renderInput).join("\n\n")
  return [
    "# Assignment",
    input.title,
    "",
    "# Mandate",
    input.mandateScope,
    "",
    "# Inputs",
    inputs,
    "",
    "# Reporting",
    "This session cannot use structured output. Report durable status by ending your message with exactly one block in this format whenever your status changes:",
    "",
    "<worker-report>",
    '{"state":"progress","summary":"one sentence","question":null,"askedBy":"","answers":""}',
    "</worker-report>",
    "",
    "state must be one of: progress while working, waiting when idle or waiting for more input, ready only when the result is ready for review, blocked or failed when a person must act, dropped when there is nothing useful to do. Always place the block last in your message."
  ].join("\n")
}

const eventTimestamp = (meta: Record<string, unknown>): number => {
  const timestamp = meta["cognition.ai/timestamp"]
  if (Predicate.isString(timestamp)) {
    const parsed = Date.parse(timestamp)
    if (!Number.isNaN(parsed)) return parsed
  }
  return Date.now()
}

const sessionMeta = (
  meta: Record<string, unknown>
): Record<string, unknown> | undefined => asRecord(meta["cognition.ai/session"])

const sessionStatusFromMeta = (
  meta: Record<string, unknown>
): string | undefined => {
  const status = sessionMeta(meta)?.["cognition.ai/sessionStatus"]
  return Predicate.isString(status) ? status : undefined
}

const chunkText = (update: Record<string, unknown>): string => {
  const content = asRecord(update.content)
  if (Predicate.isString(content?.text)) return content.text
  const meta = asRecord(update._meta)
  const message = meta?.["cognition.ai/message"]
  return Predicate.isString(message) ? message : ""
}

const toWorkerMessage = (
  kind: string,
  update: Record<string, unknown>,
  eventId: string,
  createdAt: number
): WorkerMessage | undefined => {
  const meta = asRecord(update._meta) ?? {}
  const base = { eventId, createdAt, raw: update }
  switch (kind) {
    case "agent_message_chunk":
      return { ...base, source: "worker", text: chunkText(update) }
    case "user_message_chunk":
      return { ...base, source: "user", text: chunkText(update) }
    case "agent_thought_chunk":
      return {
        ...base,
        source: "worker",
        text: `[thought] ${chunkText(update)}`
      }
    case "tool_call":
    case "tool_call_update": {
      const title = Predicate.isString(update.title) ? update.title : kind
      const status = Predicate.isString(update.status)
        ? ` (${update.status})`
        : ""
      return { ...base, source: "worker", text: `[tool] ${title}${status}` }
    }
    case "plan": {
      const entries = Array.isArray(update.entries) ? update.entries : []
      const text = entries
        .map((entry) => asRecord(entry)?.title ?? asRecord(entry)?.content)
        .filter(Predicate.isString)
        .join("; ")
      return { ...base, source: "worker", text: `[plan] ${text}` }
    }
    case "session_info_update": {
      const eventType = meta["cognition.ai/eventType"]
      return {
        ...base,
        source: "system",
        text: Predicate.isString(eventType) ? eventType : "session_info_update"
      }
    }
    case "config_option_update": {
      const id = update.configId ?? update.id
      return {
        ...base,
        source: "system",
        text: `config ${Predicate.isString(id) ? id : "option"} updated`
      }
    }
    default:
      return undefined
  }
}

const applyUpdate = (
  state: AcpSessionState,
  update: Record<string, unknown>
): AcpSessionState => {
  const meta = asRecord(update._meta) ?? {}
  const seq = state.seq + 1
  const eventIdMeta = meta["cognition.ai/eventId"]
  const eventId = Predicate.isString(eventIdMeta) ? eventIdMeta : `seq-${seq}`
  const kind = Predicate.isString(update.sessionUpdate)
    ? update.sessionUpdate
    : ""
  const message = toWorkerMessage(kind, update, eventId, eventTimestamp(meta))
  const agentText =
    kind === "agent_message_chunk"
      ? (state.agentText + chunkText(update)).slice(-maxAgentText)
      : state.agentText
  const events = [
    ...state.events.slice(-(maxBufferedEvents - 1)),
    { seq, eventId, createdAt: eventTimestamp(meta), update, message }
  ]
  return {
    ...state,
    seq,
    events,
    agentText,
    report: parseAcpWorkerReport(agentText) ?? state.report,
    sessionStatus: sessionStatusFromMeta(meta) ?? state.sessionStatus,
    raw: update
  }
}

const deriveStatus = (state: AcpSessionState): WorkerStatus => {
  if (state.turnError !== undefined) return "failed"
  if (!state.connected) return "failed"
  if (state.sessionStatus === "error") return "failed"
  if (state.sessionStatus === "exit") return "finished"
  if (state.sessionStatus === "suspended") return "suspended"
  if (state.promptPending > 0) return "running"
  switch (state.report?.state) {
    case "waiting":
    case "blocked":
      return "waiting"
    case "failed":
      return "failed"
    case "ready":
    case "dropped":
      return "finished"
    default:
      return "running"
  }
}

const workerError =
  (operation: string) =>
  (error: DevinAcpError): WorkerAgentError =>
    new WorkerAgentError({ operation, message: error.message, cause: error })

const schemaError =
  (operation: string) =>
  (cause: { readonly message: string }): WorkerAgentError =>
    new WorkerAgentError({ operation, message: cause.message, cause })

const describeCause = (cause: Cause.Cause<DevinAcpError>): string =>
  Cause.pretty(cause)

interface ResolvedOptions {
  readonly model: string
  readonly orgId?: string
  readonly repos?: ReadonlyArray<string>
  readonly personaSlug?: string
  readonly platform?: string
  readonly cwd: string
}

const selectOptionValues = (
  configOptions: unknown,
  id: string
): ReadonlyArray<string> | undefined => {
  if (!Array.isArray(configOptions)) return undefined
  const option = configOptions.map(asRecord).find((record) => record?.id === id)
  const values = option?.options
  if (!Array.isArray(values)) return undefined
  const result: Array<string> = []
  for (const value of values) {
    const record = asRecord(value)
    if (Predicate.isString(record?.value)) result.push(record.value)
    if (Array.isArray(record?.options)) {
      for (const nested of record.options) {
        const nestedRecord = asRecord(nested)
        if (Predicate.isString(nestedRecord?.value)) {
          result.push(nestedRecord.value)
        }
      }
    }
  }
  return result
}

const advertisedOptionIds = (configOptions: unknown): ReadonlySet<string> => {
  const ids = new Set<string>()
  if (!Array.isArray(configOptions)) return ids
  for (const option of configOptions) {
    const record = asRecord(option)
    if (Predicate.isString(record?.id)) ids.add(record.id)
  }
  return ids
}

const buildWorker = (
  config: DevinAcpConfig,
  connector: DevinAcpConnector
): Effect.Effect<WorkerAgent["Service"], never, Scope.Scope> =>
  Effect.gen(function* () {
    const requestTimeout = config.requestTimeout ?? defaultRequestTimeout
    const terminateTimeout = config.terminateTimeout ?? defaultTerminateTimeout
    const sessions = yield* Ref.make(new Map<string, AcpSession>())
    const attachLock = Semaphore.makeUnsafe(1)

    const pumpUpdates = (
      session: AcpSession,
      update: DevinAcpNotification
    ): Effect.Effect<void> => {
      if (update.method !== "session/update") return Effect.void
      const params = asRecord(update.params)
      if (params?.sessionId !== session.sessionId) return Effect.void
      const sessionUpdate = asRecord(params.update)
      if (sessionUpdate === undefined) return Effect.void
      return Ref.update(session.state, (state) =>
        applyUpdate(state, sessionUpdate)
      )
    }

    const startPump = (session: AcpSession) =>
      Effect.forkIn(
        Effect.forever(
          Effect.flatMap(Queue.take(session.connection.updates), (update) =>
            pumpUpdates(session, update)
          )
        ).pipe(
          Effect.catch(() => Effect.void),
          Effect.ensuring(
            Ref.update(session.state, (state) => ({
              ...state,
              connected: false
            }))
          )
        ),
        session.scope
      )

    const sendPrompt = Effect.fnUntraced(function* (
      session: AcpSession,
      text: string
    ) {
      const dispatched = yield* session.connection.send("session/prompt", {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text }]
      })
      yield* Ref.update(session.state, (state) => ({
        ...state,
        promptPending: state.promptPending + 1,
        turnError: undefined
      }))
      yield* Effect.forkIn(
        dispatched.await.pipe(
          Effect.onExit((exit) =>
            Ref.update(session.state, (state) => {
              if (Exit.isSuccess(exit)) {
                const result = asRecord(exit.value)
                const meta = asRecord(result?._meta) ?? {}
                const stopReason = result?.stopReason
                return {
                  ...state,
                  promptPending: Math.max(0, state.promptPending - 1),
                  stopReason: Predicate.isString(stopReason)
                    ? stopReason
                    : state.stopReason,
                  sessionStatus:
                    sessionStatusFromMeta(meta) ?? state.sessionStatus,
                  raw: result ?? state.raw
                }
              }
              return {
                ...state,
                promptPending: Math.max(0, state.promptPending - 1),
                turnError: describeCause(exit.cause)
              }
            })
          ),
          Effect.catch(() => Effect.void)
        ),
        session.scope
      )
    })

    const setConfigOption = (
      connection: DevinAcpConnection,
      sessionId: string,
      configId: string,
      value: string,
      validValues?: ReadonlyArray<string>
    ) =>
      Effect.gen(function* () {
        if (validValues !== undefined && !validValues.includes(value)) {
          return yield* new DevinAcpError({
            operation: "session/set_config_option",
            message: `value ${JSON.stringify(value)} is not one of the advertised ${configId} options: ${validValues.join(", ")}`
          })
        }
        yield* connection.request(
          "session/set_config_option",
          { sessionId, configId, value },
          { timeout: requestTimeout }
        )
      })

    const configureSession = (
      connection: DevinAcpConnection,
      sessionId: string,
      configOptions: unknown,
      resolved: ResolvedOptions
    ) =>
      Effect.gen(function* () {
        const ids = advertisedOptionIds(configOptions)
        yield* setConfigOption(
          connection,
          sessionId,
          "devin_version",
          resolved.model,
          selectOptionValues(configOptions, "devin_version")
        )
        const optional: ReadonlyArray<readonly [string, string | undefined]> = [
          ["org_id", resolved.orgId],
          ["repos", resolved.repos?.[0]],
          ["persona_slug", resolved.personaSlug],
          ["platform", resolved.platform]
        ]
        for (const [id, value] of optional) {
          if (value === undefined) continue
          if (!ids.has(id)) {
            yield* Effect.logWarning(
              `DevinAcp: agent does not advertise config option ${id}; skipping`
            )
            continue
          }
          yield* setConfigOption(connection, sessionId, id, value)
        }
      })

    const openConnection = Effect.fnUntraced(function* () {
      const scope = yield* Scope.make()
      const acquire = Effect.gen(function* () {
        const connection = yield* connector().pipe(Scope.provide(scope))
        yield* connection.request(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false
            },
            clientInfo: { name: "ds-tag", version: "0.0.0" }
          },
          { timeout: requestTimeout }
        )
        return { scope, connection }
      })
      return yield* acquire.pipe(
        Effect.onError(() => Scope.close(scope, Exit.void))
      )
    })

    const registerSession = Effect.fnUntraced(function* (
      scope: Scope.Closeable,
      connection: DevinAcpConnection,
      sessionId: string,
      raw?: unknown
    ) {
      const state = yield* Ref.make(emptySessionState(raw))
      const session: AcpSession = {
        sessionId,
        scope,
        connection,
        state
      }
      yield* startPump(session)
      yield* Ref.update(sessions, (map) => new Map(map).set(sessionId, session))
      return session
    })

    const newSession = (
      resolved: ResolvedOptions
    ): Effect.Effect<AcpSession, DevinAcpError> =>
      Effect.gen(function* () {
        const { scope, connection } = yield* openConnection()
        const create = Effect.gen(function* () {
          const created = yield* connection.request(
            "session/new",
            { cwd: resolved.cwd, mcpServers: [] },
            { timeout: requestTimeout }
          )
          const result = asRecord(created)
          const sessionId = result?.sessionId
          if (!Predicate.isString(sessionId)) {
            return yield* new DevinAcpError({
              operation: "session/new",
              message: "session/new did not return a string sessionId"
            })
          }
          const session = yield* registerSession(
            scope,
            connection,
            sessionId,
            created
          )
          yield* configureSession(
            connection,
            sessionId,
            result?.configOptions,
            resolved
          )
          return session
        })
        return yield* create.pipe(
          Effect.onError(() => Scope.close(scope, Exit.void))
        )
      })

    const attachSession = (
      sessionId: string
    ): Effect.Effect<AcpSession, DevinAcpError> =>
      Effect.gen(function* () {
        const { scope, connection } = yield* openConnection()
        const attach = Effect.gen(function* () {
          const loaded = yield* connection
            .request(
              "session/load",
              {
                sessionId,
                cwd: config.cwd ?? process.cwd(),
                mcpServers: []
              },
              { timeout: requestTimeout }
            )
            .pipe(
              Effect.catch((loadError) =>
                connection
                  .request(
                    "session/resume",
                    {
                      sessionId,
                      cwd: config.cwd ?? process.cwd(),
                      mcpServers: []
                    },
                    { timeout: requestTimeout }
                  )
                  .pipe(
                    Effect.mapError(
                      () =>
                        new DevinAcpError({
                          operation: "attach",
                          message: `cannot attach to session ${sessionId}: ${loadError.message}`
                        })
                    )
                  )
              )
            )
          return yield* registerSession(scope, connection, sessionId, loaded)
        })
        return yield* attach.pipe(
          Effect.onError(() => Scope.close(scope, Exit.void))
        )
      })

    const closeSession = (session: AcpSession) =>
      Effect.gen(function* () {
        yield* Ref.update(sessions, (map) => {
          const next = new Map(map)
          next.delete(session.sessionId)
          return next
        })
        yield* Ref.update(session.state, (state) => ({
          ...state,
          connected: false
        }))
        yield* session.connection
          .request(
            "session/close",
            { sessionId: session.sessionId },
            { timeout: terminateTimeout }
          )
          .pipe(
            Effect.catch(() =>
              session.connection.notify("session/cancel", {
                sessionId: session.sessionId
              })
            ),
            Effect.catch((error) =>
              Effect.logDebug("DevinAcp: session shutdown failed", {
                sessionId: session.sessionId,
                error: error.message
              })
            )
          )
        yield* Scope.close(session.scope, Exit.void)
      })

    const ensureSession = (
      binding: WorkerBinding
    ): Effect.Effect<AcpSession, WorkerAgentError> =>
      attachLock.withPermits(1)(
        Effect.gen(function* () {
          const existing = (yield* Ref.get(sessions)).get(binding.id)
          if (existing !== undefined) {
            const connected = (yield* Ref.get(existing.state)).connected
            if (connected) return existing
            yield* closeSession(existing).pipe(Effect.ignore)
          }
          return yield* attachSession(binding.id).pipe(
            Effect.mapError(workerError("attach"))
          )
        })
      )

    const start = Effect.fn("DevinAcpWorkerAgent.start")(function* (
      input: StartWorkerAssignment
    ) {
      const options = yield* decodeDevinAcpWorkerOptions(
        input.options ?? {}
      ).pipe(Effect.mapError(schemaError("start")))
      const resolved: ResolvedOptions = {
        model: normalizeAcpModel(options.model ?? config.model ?? defaultModel),
        orgId: options.orgId ?? config.orgId,
        repos: options.repos ?? config.repos,
        personaSlug: options.personaSlug ?? config.personaSlug,
        platform: options.platform ?? config.platform,
        cwd: options.cwd ?? config.cwd ?? process.cwd()
      }
      const session = yield* newSession(resolved).pipe(
        Effect.mapError(workerError("start"))
      )
      yield* sendPrompt(session, renderAcpAssignmentPrompt(input)).pipe(
        Effect.mapError(workerError("start.prompt"))
      )
      return {
        binding: { type: "devin-acp", id: session.sessionId },
        raw: { sessionId: session.sessionId }
      }
    })

    const send = Effect.fn("DevinAcpWorkerAgent.send")(function* (
      binding: WorkerBinding,
      input: SchedulerInput
    ) {
      const session = yield* ensureSession(binding)
      yield* sendPrompt(session, renderInput(input)).pipe(
        Effect.mapError(workerError("send.prompt"))
      )
    })

    const observe = Effect.fn("DevinAcpWorkerAgent.observe")(function* (
      binding: WorkerBinding,
      cursor?: string
    ) {
      const session = yield* ensureSession(binding)
      const state = yield* Ref.get(session.state)
      const index =
        cursor === undefined
          ? -1
          : state.events.findIndex((event) => event.eventId === cursor)
      const fresh =
        cursor === undefined || index === -1
          ? state.events
          : state.events.slice(index + 1)
      const messages = fresh.flatMap((event) =>
        event.message === undefined ? [] : [event.message]
      )
      const last = state.events[state.events.length - 1]
      return {
        status: deriveStatus(state),
        report: state.report,
        messages,
        cursor: last?.eventId ?? cursor,
        raw: state.raw
      } satisfies WorkerObservation
    })

    const terminate = Effect.fn("DevinAcpWorkerAgent.terminate")(function* (
      binding: WorkerBinding
    ) {
      const existing = (yield* Ref.get(sessions)).get(binding.id)
      if (existing !== undefined) {
        yield* closeSession(existing)
        return
      }
      yield* attachSession(binding.id).pipe(
        Effect.flatMap(closeSession),
        Effect.catch((error) =>
          Effect.logWarning(
            `DevinAcp: could not attach to session ${binding.id} for termination: ${error.message}`
          )
        )
      )
    })

    yield* Effect.addFinalizer(() =>
      Effect.flatMap(Ref.get(sessions), (map) =>
        Effect.forEach(map.values(), closeSession, { discard: true }).pipe(
          Effect.catch(() => Effect.void)
        )
      )
    )

    return WorkerAgent.of({ start, send, observe, terminate })
  })

/**
 * Build the `WorkerAgent` service over an injected `DevinAcpConnector`.
 *
 * This is the seam used by tests to drive the adapter against a fake
 * transport; production code should use `devinAcpWorkerAgentLayer`.
 */
export const devinAcpWorkerAgentWithConnector = (
  config: DevinAcpConfig,
  connector: DevinAcpConnector
): Effect.Effect<WorkerAgent["Service"], never, Scope.Scope> =>
  buildWorker(config, connector)

/**
 * WorkerAgent layer that drives Devin Cloud sessions over
 * `devin acp --cloud`, enabling free SWE-2.1 models which the v3 REST API
 * cannot start.
 *
 * One `devin acp --cloud` child process is spawned per session. The spawned
 * CLI must already be authenticated (`devin auth login`). Bindings have
 * `{ type: "devin-acp", id }` where `id` is the cloud session id returned by
 * `session/new`, e.g. `devin-<hex>` — the same id the REST API uses.
 */
export const devinAcpWorkerAgentLayer = (
  config: DevinAcpConfig = {}
): Layer.Layer<
  WorkerAgent,
  DevinAcpError,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  Layer.effect(
    WorkerAgent,
    Effect.gen(function* () {
      const connector =
        config.connector ??
        (yield* devinAcpStdioConnector({
          command: config.command,
          args: config.args,
          cwd: config.cwd,
          env: config.env
        }))
      return yield* buildWorker(config, connector)
    })
  )

/**
 * `devinAcpWorkerAgentLayer` bundled with the Node child-process spawner so
 * it needs no ambient platform services.
 */
export const devinAcpWorkerAgentNodeLayer = (
  config: DevinAcpConfig = {}
): Layer.Layer<WorkerAgent, DevinAcpError> =>
  devinAcpWorkerAgentLayer(config).pipe(Layer.provide(NodeServices.layer))
