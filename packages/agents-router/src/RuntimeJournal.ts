import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core"
import type { ImageContent, TextContent, Usage } from "@earendil-works/pi-ai"
import { Context, Effect, Layer, Schema } from "effect"
import { randomUUID } from "node:crypto"
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  truncateSync,
  unlinkSync,
  writeSync
} from "node:fs"
import { dirname, join } from "node:path"

/** Current runtime journal format version. */
export const runtimeJournalVersion = 1

/**
 * First line of a runtime journal file.
 *
 * The journal id is the RuntimeSession identity. It is intentionally distinct
 * from the logical router session id that owns or resumes the runtime.
 */
export interface RuntimeJournalHeader {
  readonly type: "runtime_session"
  readonly version: typeof runtimeJournalVersion
  readonly id: string
  readonly timestamp: string
}

/** Common metadata for one append-only runtime journal entry. */
export interface RuntimeJournalEntryBase {
  readonly type: string
  readonly id: string
  readonly parentId: string | null
  readonly timestamp: string
}

/** A finalized model-visible message exactly as committed to the runtime journal. */
export interface RuntimeJournalMessageEntry extends RuntimeJournalEntryBase {
  readonly type: "message"
  readonly message: AgentMessage
}

/** The model selected for subsequent runtime turns. */
export interface RuntimeJournalModelEntry extends RuntimeJournalEntryBase {
  readonly type: "model_change"
  readonly provider: string
  readonly modelId: string
}

/** The thinking level selected for subsequent runtime turns. */
export interface RuntimeJournalThinkingEntry extends RuntimeJournalEntryBase {
  readonly type: "thinking_level_change"
  readonly thinkingLevel: ThinkingLevel
}

/** Pi-aligned extension state that does not participate in model context. */
export interface RuntimeJournalCustomEntry extends RuntimeJournalEntryBase {
  readonly type: "custom"
  readonly customType: string
  readonly data?: unknown
}

/** Pi-aligned extension-authored message that contributes user-role model context. */
export interface RuntimeJournalCustomMessageEntry extends RuntimeJournalEntryBase {
  readonly type: "custom_message"
  readonly customType: string
  readonly content: string | ReadonlyArray<TextContent | ImageContent>
  readonly details?: unknown
  readonly display: boolean
}

/** Pi-aligned usage accounting entry. */
export interface RuntimeJournalUsageEntry extends RuntimeJournalEntryBase {
  readonly type: "usage"
  readonly kind: string
  readonly provider: string
  readonly model: string
  readonly usage: Usage
  readonly note?: string
}

/** A versioned runtime journal entry. */
export type RuntimeJournalEntry =
  | RuntimeJournalMessageEntry
  | RuntimeJournalModelEntry
  | RuntimeJournalThinkingEntry
  | RuntimeJournalCustomEntry
  | RuntimeJournalCustomMessageEntry
  | RuntimeJournalUsageEntry

/** Payload accepted before the journal assigns chain metadata. */
export type RuntimeJournalEntryPayload =
  | {
      readonly type: "message"
      readonly message: AgentMessage
    }
  | {
      readonly type: "model_change"
      readonly provider: string
      readonly modelId: string
    }
  | {
      readonly thinkingLevel: ThinkingLevel
      readonly type: "thinking_level_change"
    }
  | {
      readonly type: "custom"
      readonly customType: string
      readonly data?: unknown
    }
  | {
      readonly type: "custom_message"
      readonly customType: string
      readonly content: string | ReadonlyArray<TextContent | ImageContent>
      readonly details?: unknown
      readonly display: boolean
    }
  | {
      readonly type: "usage"
      readonly kind: string
      readonly provider: string
      readonly model: string
      readonly usage: Usage
      readonly note?: string
    }

/** Exact runtime state reconstructed from journal entries. */
export interface RuntimeJournalState {
  readonly messages: ReadonlyArray<AgentMessage>
  readonly model?:
    | {
        readonly provider: string
        readonly modelId: string
      }
    | undefined
  readonly thinkingLevel?: ThinkingLevel | undefined
}

/** A parsed runtime journal and its reconstructed state. */
export interface RuntimeJournalInspection {
  readonly filePath: string
  readonly header: RuntimeJournalHeader
  readonly entries: ReadonlyArray<RuntimeJournalEntry>
  readonly state: RuntimeJournalState
  readonly ignoredTrailingBytes: number
}

/**
 * Promise-native runtime journal handle used inside agent event callbacks.
 *
 * Entries are complete JSON values and are never truncated. `append` resolves
 * only after the complete JSONL line and filesystem sync complete. Closing a
 * journal does not delete or alter existing entries.
 */
export interface RuntimeJournal {
  readonly filePath: string
  readonly header: RuntimeJournalHeader
  entries(): ReadonlyArray<RuntimeJournalEntry>
  append(payload: RuntimeJournalEntryPayload): Promise<RuntimeJournalEntry>
  close(): Promise<void>
}

/** A runtime journal storage or format failure. */
export class RuntimeJournalError extends Schema.TaggedError<RuntimeJournalError>()(
  "RuntimeJournalError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const runtimeJournalError = (operation: string) => (cause: unknown) =>
  new RuntimeJournalError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const unknownProperties = Schema.Record(Schema.String, Schema.Unknown)

const headerSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("runtime_session"),
    version: Schema.Literal(runtimeJournalVersion),
    id: Schema.String,
    timestamp: Schema.String
  }),
  [unknownProperties]
)

const agentMessageSchema = Schema.StructWithRest(
  Schema.Struct({
    role: Schema.Literals(["system", "user", "assistant", "toolResult"]),
    timestamp: Schema.Number
  }),
  [unknownProperties]
)

const entryBaseFields = {
  id: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  timestamp: Schema.String
}

const messageEntrySchema = Schema.StructWithRest(
  Schema.Struct({
    ...entryBaseFields,
    type: Schema.Literal("message"),
    message: agentMessageSchema
  }),
  [unknownProperties]
)

const modelEntrySchema = Schema.StructWithRest(
  Schema.Struct({
    ...entryBaseFields,
    type: Schema.Literal("model_change"),
    provider: Schema.String,
    modelId: Schema.String
  }),
  [unknownProperties]
)

const thinkingEntrySchema = Schema.StructWithRest(
  Schema.Struct({
    ...entryBaseFields,
    type: Schema.Literal("thinking_level_change"),
    thinkingLevel: Schema.Literals([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ])
  }),
  [unknownProperties]
)

const customEntrySchema = Schema.StructWithRest(
  Schema.Struct({
    ...entryBaseFields,
    type: Schema.Literal("custom"),
    customType: Schema.String
  }),
  [unknownProperties]
)

const customMessageEntrySchema = Schema.StructWithRest(
  Schema.Struct({
    ...entryBaseFields,
    type: Schema.Literal("custom_message"),
    customType: Schema.String,
    content: Schema.Unknown,
    display: Schema.Boolean
  }),
  [unknownProperties]
)

const usageEntrySchema = Schema.StructWithRest(
  Schema.Struct({
    ...entryBaseFields,
    type: Schema.Literal("usage"),
    kind: Schema.String,
    provider: Schema.String,
    model: Schema.String,
    usage: unknownProperties
  }),
  [unknownProperties]
)

const decodeHeader = Schema.decodeUnknownSync(headerSchema)
const decodeMessageEntry = Schema.decodeUnknownSync(messageEntrySchema)
const decodeModelEntry = Schema.decodeUnknownSync(modelEntrySchema)
const decodeThinkingEntry = Schema.decodeUnknownSync(thinkingEntrySchema)
const decodeCustomEntry = Schema.decodeUnknownSync(customEntrySchema)
const decodeCustomMessageEntry = Schema.decodeUnknownSync(
  customMessageEntrySchema
)
const decodeUsageEntry = Schema.decodeUnknownSync(usageEntrySchema)

/** Validates a RuntimeSession id for use as a journal file name. */
export const assertValidRuntimeSessionId = (id: string): void => {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id)) {
    throw new Error(
      "Runtime session id must be non-empty, contain only alphanumeric characters, '-', '_', and '.', and start and end with an alphanumeric character"
    )
  }
}

const generateEntryId = (ids: ReadonlySet<string>): string => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const id = randomUUID().slice(0, 8)
    if (!ids.has(id)) return id
  }
  return randomUUID()
}

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const invalidJournal = (filePath: string, message: string): Error =>
  new Error(`Invalid runtime journal ${filePath}: ${message}`)

const decodeEntry = (
  value: unknown,
  filePath: string,
  lineNumber: number
): RuntimeJournalEntry => {
  try {
    if (typeof value === "object" && value !== null && "type" in value) {
      switch (value.type) {
        case "message":
          return decodeMessageEntry(
            value
          ) as unknown as RuntimeJournalMessageEntry
        case "model_change":
          return decodeModelEntry(value) as unknown as RuntimeJournalModelEntry
        case "thinking_level_change":
          return decodeThinkingEntry(
            value
          ) as unknown as RuntimeJournalThinkingEntry
        case "custom":
          return decodeCustomEntry(
            value
          ) as unknown as RuntimeJournalCustomEntry
        case "custom_message":
          return decodeCustomMessageEntry(
            value
          ) as unknown as RuntimeJournalCustomMessageEntry
        case "usage":
          return decodeUsageEntry(value) as unknown as RuntimeJournalUsageEntry
      }
    }
  } catch (error) {
    throw invalidJournal(
      filePath,
      `line ${lineNumber} does not match the journal schema: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  throw invalidJournal(filePath, `line ${lineNumber} has an unknown entry type`)
}

interface ParsedJournalFile {
  readonly header: RuntimeJournalHeader
  readonly entries: Array<RuntimeJournalEntry>
  readonly committedLength: number
  readonly ignoredTrailingBytes: number
}

const parseJournalBuffer = (
  buffer: Buffer,
  filePath: string
): ParsedJournalFile => {
  const lines: Array<{ readonly lineNumber: number; readonly value: unknown }> =
    []
  let offset = 0
  let lineNumber = 0
  while (offset < buffer.length) {
    const newline = buffer.indexOf(0x0a, offset)
    if (newline === -1) break
    lineNumber++
    const text = buffer.subarray(offset, newline).toString("utf8")
    try {
      lines.push({ lineNumber, value: JSON.parse(text) })
    } catch (error) {
      throw invalidJournal(
        filePath,
        `line ${lineNumber} is malformed JSON: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    offset = newline + 1
  }

  const first = lines[0]
  if (first === undefined) {
    throw invalidJournal(filePath, "missing runtime session header")
  }

  let header: RuntimeJournalHeader
  try {
    header = decodeHeader(first.value) as RuntimeJournalHeader
    assertValidRuntimeSessionId(header.id)
  } catch (error) {
    throw invalidJournal(
      filePath,
      `line 1 is not a valid runtime session header: ${error instanceof Error ? error.message : String(error)}`
    )
  }

  const entries: Array<RuntimeJournalEntry> = []
  const ids = new Set<string>()
  let parentId: string | null = null
  for (const line of lines.slice(1)) {
    const entry = decodeEntry(line.value, filePath, line.lineNumber)
    if (ids.has(entry.id)) {
      throw invalidJournal(
        filePath,
        `line ${line.lineNumber} duplicates entry id ${entry.id}`
      )
    }
    if (entry.parentId !== parentId) {
      throw invalidJournal(
        filePath,
        `line ${line.lineNumber} breaks the append-only entry chain`
      )
    }
    ids.add(entry.id)
    entries.push(entry)
    parentId = entry.id
  }

  return {
    header,
    entries,
    committedLength: offset,
    ignoredTrailingBytes: buffer.length - offset
  }
}

/** Reconstructs exact model-visible runtime state from validated journal entries. */
export const projectRuntimeJournalEntries = (
  entries: ReadonlyArray<RuntimeJournalEntry>
): RuntimeJournalState => {
  const messages: Array<AgentMessage> = []
  let model: RuntimeJournalState["model"]
  let thinkingLevel: ThinkingLevel | undefined
  for (const entry of entries) {
    switch (entry.type) {
      case "message":
        messages.push(cloneJson(entry.message))
        break
      case "model_change":
        model = { provider: entry.provider, modelId: entry.modelId }
        break
      case "thinking_level_change":
        thinkingLevel = entry.thinkingLevel
        break
      case "custom_message": {
        const timestamp = Date.parse(entry.timestamp)
        messages.push({
          role: "user",
          content:
            typeof entry.content === "string"
              ? entry.content
              : [...entry.content],
          timestamp: Number.isNaN(timestamp) ? 0 : timestamp
        })
        break
      }
      case "custom":
      case "usage":
        break
    }
  }
  return { messages, model, thinkingLevel }
}

const writeAll = (fd: number, buffer: Buffer): void => {
  let offset = 0
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset)
    if (written === 0) {
      throw new Error("Filesystem write made no progress")
    }
    offset += written
  }
}

const fsyncDirectory = (path: string): void => {
  const fd = openSync(path, "r")
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

class FileRuntimeJournal implements RuntimeJournal {
  private readonly ids = new Set<string>()
  private readonly journalEntries: Array<RuntimeJournalEntry>
  private leafId: string | null
  private queue: Promise<void> = Promise.resolve()
  private closed = false

  constructor(
    readonly filePath: string,
    readonly header: RuntimeJournalHeader,
    entries: ReadonlyArray<RuntimeJournalEntry>,
    private readonly fd: number
  ) {
    this.journalEntries = [...entries]
    for (const entry of entries) this.ids.add(entry.id)
    this.leafId = entries[entries.length - 1]?.id ?? null
  }

  entries(): ReadonlyArray<RuntimeJournalEntry> {
    return [...this.journalEntries]
  }

  append(payload: RuntimeJournalEntryPayload): Promise<RuntimeJournalEntry> {
    if (this.closed) {
      return Promise.reject(
        new Error(`Runtime journal is closed: ${this.filePath}`)
      )
    }
    const operation = this.queue.then(() => this.appendNow(payload))
    this.queue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  close(): Promise<void> {
    const operation = this.queue.then(() => {
      if (!this.closed) {
        this.closed = true
        closeSync(this.fd)
      }
    })
    this.queue = operation.catch(() => undefined)
    return operation
  }

  private appendNow(payload: RuntimeJournalEntryPayload): RuntimeJournalEntry {
    if (this.closed) {
      throw new Error(`Runtime journal is closed: ${this.filePath}`)
    }
    const canonicalPayload = cloneJson(payload)
    const base = {
      id: generateEntryId(this.ids),
      parentId: this.leafId,
      timestamp: new Date().toISOString()
    }
    let entry: RuntimeJournalEntry
    switch (canonicalPayload.type) {
      case "message":
        entry = { ...base, type: "message", message: canonicalPayload.message }
        break
      case "model_change":
        entry = {
          ...base,
          type: "model_change",
          provider: canonicalPayload.provider,
          modelId: canonicalPayload.modelId
        }
        break
      case "thinking_level_change":
        entry = {
          ...base,
          type: "thinking_level_change",
          thinkingLevel: canonicalPayload.thinkingLevel
        }
        break
      case "custom":
        entry = {
          ...base,
          type: "custom",
          customType: canonicalPayload.customType,
          ...(canonicalPayload.data === undefined
            ? {}
            : { data: canonicalPayload.data })
        }
        break
      case "custom_message":
        entry = {
          ...base,
          type: "custom_message",
          customType: canonicalPayload.customType,
          content: canonicalPayload.content,
          ...(canonicalPayload.details === undefined
            ? {}
            : { details: canonicalPayload.details }),
          display: canonicalPayload.display
        }
        break
      case "usage":
        entry = {
          ...base,
          type: "usage",
          kind: canonicalPayload.kind,
          provider: canonicalPayload.provider,
          model: canonicalPayload.model,
          usage: canonicalPayload.usage,
          ...(canonicalPayload.note === undefined
            ? {}
            : { note: canonicalPayload.note })
        }
        break
    }
    writeAll(this.fd, Buffer.from(`${JSON.stringify(entry)}\n`, "utf8"))
    fsyncSync(this.fd)
    this.journalEntries.push(entry)
    this.ids.add(entry.id)
    this.leafId = entry.id
    return entry
  }
}

const createFileJournal = (
  rootDirectory: string,
  runtimeSessionId: string
): RuntimeJournal => {
  assertValidRuntimeSessionId(runtimeSessionId)
  mkdirSync(rootDirectory, { recursive: true })
  const filePath = join(rootDirectory, `${runtimeSessionId}.jsonl`)
  if (existsSync(filePath)) {
    throw new Error(`Runtime journal already exists: ${filePath}`)
  }
  const header: RuntimeJournalHeader = {
    type: "runtime_session",
    version: runtimeJournalVersion,
    id: runtimeSessionId,
    timestamp: new Date().toISOString()
  }
  const temporaryPath = join(
    rootDirectory,
    `.${runtimeSessionId}.${randomUUID()}.tmp`
  )
  const temporaryFd = openSync(temporaryPath, "wx")
  try {
    writeAll(temporaryFd, Buffer.from(`${JSON.stringify(header)}\n`, "utf8"))
    fsyncSync(temporaryFd)
  } catch (error) {
    try {
      unlinkSync(temporaryPath)
    } catch {
      void 0
    }
    throw error
  } finally {
    closeSync(temporaryFd)
  }
  try {
    renameSync(temporaryPath, filePath)
  } catch (error) {
    try {
      unlinkSync(temporaryPath)
    } catch {
      void 0
    }
    throw error
  }
  fsyncDirectory(dirname(filePath))
  return new FileRuntimeJournal(filePath, header, [], openSync(filePath, "a"))
}

const openFileJournal = (
  filePath: string,
  expectedRuntimeSessionId?: string
): RuntimeJournal => {
  if (!existsSync(filePath)) {
    throw new Error(`Runtime journal does not exist: ${filePath}`)
  }
  const parsed = parseJournalBuffer(readFileSync(filePath), filePath)
  if (
    expectedRuntimeSessionId !== undefined &&
    parsed.header.id !== expectedRuntimeSessionId
  ) {
    throw new Error(
      `Runtime journal ${filePath} belongs to runtime session ${parsed.header.id}, not ${expectedRuntimeSessionId}`
    )
  }
  if (parsed.ignoredTrailingBytes > 0) {
    truncateSync(filePath, parsed.committedLength)
  }
  const fd = openSync(filePath, "a")
  if (parsed.ignoredTrailingBytes > 0) {
    fsyncSync(fd)
  }
  return new FileRuntimeJournal(filePath, parsed.header, parsed.entries, fd)
}

/**
 * Effect service for file-volume-backed runtime journals.
 *
 * The file implementation writes headers through a same-directory temporary
 * file plus rename and appends complete newline-terminated JSONL records with
 * an fsync before acknowledgment. On open, an unterminated trailing fragment
 * is treated as an uncommitted crash remnant and truncated; malformed complete
 * lines or chain violations fail without modifying the file. A journal file
 * must have only one writer at a time.
 */
export class RuntimeJournalStore extends Context.Service<
  RuntimeJournalStore,
  {
    create(input: {
      readonly runtimeSessionId: string
    }): Effect.Effect<RuntimeJournal, RuntimeJournalError>
    open(input: {
      readonly filePath: string
      readonly expectedRuntimeSessionId?: string
    }): Effect.Effect<RuntimeJournal, RuntimeJournalError>
    inspect(input: {
      readonly filePath: string
      readonly expectedRuntimeSessionId?: string
    }): Effect.Effect<RuntimeJournalInspection, RuntimeJournalError>
  }
>()("ds-tag/agents-router/RuntimeJournalStore") {
  /**
   * Creates a journal store rooted at one file-volume directory.
   *
   * Journal file names are `<runtimeSessionId>.jsonl` under that directory.
   * The root is created when the store first creates a journal.
   */
  static readonly layer = (
    rootDirectory: string
  ): Layer.Layer<RuntimeJournalStore> =>
    Layer.succeed(
      RuntimeJournalStore,
      RuntimeJournalStore.of({
        create: Effect.fn("RuntimeJournalStore.create")((input) =>
          Effect.tryPromise({
            try: async () =>
              createFileJournal(rootDirectory, input.runtimeSessionId),
            catch: runtimeJournalError("create")
          })
        ),
        open: Effect.fn("RuntimeJournalStore.open")((input) =>
          Effect.tryPromise({
            try: async () => {
              if (input.expectedRuntimeSessionId !== undefined) {
                assertValidRuntimeSessionId(input.expectedRuntimeSessionId)
              }
              return openFileJournal(
                input.filePath,
                input.expectedRuntimeSessionId
              )
            },
            catch: runtimeJournalError("open")
          })
        ),
        inspect: Effect.fn("RuntimeJournalStore.inspect")((input) =>
          Effect.try({
            try: () => {
              if (!existsSync(input.filePath)) {
                throw new Error(
                  `Runtime journal does not exist: ${input.filePath}`
                )
              }
              const parsed = parseJournalBuffer(
                readFileSync(input.filePath),
                input.filePath
              )
              if (
                input.expectedRuntimeSessionId !== undefined &&
                parsed.header.id !== input.expectedRuntimeSessionId
              ) {
                throw new Error(
                  `Runtime journal ${input.filePath} belongs to runtime session ${parsed.header.id}, not ${input.expectedRuntimeSessionId}`
                )
              }
              return {
                filePath: input.filePath,
                header: parsed.header,
                entries: parsed.entries,
                state: projectRuntimeJournalEntries(parsed.entries),
                ignoredTrailingBytes: parsed.ignoredTrailingBytes
              } satisfies RuntimeJournalInspection
            },
            catch: runtimeJournalError("inspect")
          })
        )
      })
    )
}
