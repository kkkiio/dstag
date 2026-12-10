import type { AgentMessage } from "@earendil-works/pi-agent-core"
import type { RuntimeJournalEntry } from "./RuntimeJournal.js"
import type { RuntimeSessionEvent } from "./RuntimeSession.js"

/** Pi session entry types represented by the control-plane SessionLogs projection. */
export type PiSessionEntryType =
  | "message"
  | "thinking_level_change"
  | "model_change"
  | "usage"
  | "compaction"
  | "branch_summary"
  | "custom"
  | "custom_message"
  | "context_edit"
  | "label"
  | "session_info"

/** Configuration for projecting runtime entries into SessionLogs-shaped records. */
export interface SessionLogProjectionOptions {
  readonly toolResultTextMaxChars?: number
  readonly eventEntryAt?: string
}

/** Tool content after semantic projection; image bytes are represented by metadata only. */
export type SessionLogToolContent =
  | {
      readonly type: "text"
      readonly text: string
      readonly truncated: boolean
    }
  | {
      readonly type: "image"
      readonly omitted: true
    }

/** Truncation policy metadata stored beside a projected entry. */
export interface SessionLogTruncationMetadata {
  readonly policy: string
  readonly maxChars: number
  readonly originalChars: number
  readonly retainedChars: number
  readonly parts: ReadonlyArray<{
    readonly index: number
    readonly originalChars: number
    readonly retainedChars: number
  }>
  readonly [key: string]: unknown
}

/**
 * Pi-aligned SessionLogs record derived from runtime execution or journal data.
 *
 * `rawEntry` is a projected entry safe for PostgreSQL persistence. It is not a
 * peer entry taxonomy: operational observations use `entryType: "custom"` and
 * a `customType` in the `ds-tag` namespace. Exact untrimmed content remains in
 * the runtime journal.
 */
export interface SessionLogRecord {
  readonly sequence: number
  readonly entryId: string
  readonly parentEntryId: string | null
  readonly entryType: PiSessionEntryType
  readonly customType?: string | undefined
  readonly role?: string | undefined
  readonly content?: string | undefined
  readonly rawEntry: Record<string, unknown>
  readonly truncated: boolean
  readonly truncation?: SessionLogTruncationMetadata | undefined
  readonly entryAt?: string | undefined
}

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const cloneRecord = (value: unknown): Record<string, unknown> =>
  cloneJson(value) as Record<string, unknown>

const textParts = (
  content:
    string | ReadonlyArray<{ readonly type: string; readonly text?: string }>
): string =>
  typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("")

const messageText = (message: AgentMessage): string | undefined => {
  if (message.role === "user" || message.role === "system") {
    return textParts(message.content)
  }
  if (message.role === "assistant") {
    return message.content
      .filter((part) => part.type === "text" || part.type === "thinking")
      .map((part) => (part.type === "text" ? part.text : part.thinking))
      .join("")
  }
  if (message.role === "toolResult") {
    return message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("")
  }
  return undefined
}

const projectToolResultContent = (
  message: AgentMessage,
  maxChars: number | undefined
): {
  readonly content: ReadonlyArray<SessionLogToolContent>
  readonly truncated: boolean
  readonly truncation?: SessionLogTruncationMetadata
} => {
  if (message.role !== "toolResult") return { content: [], truncated: false }
  const parts: Array<{
    readonly index: number
    readonly originalChars: number
    readonly retainedChars: number
  }> = []
  let originalChars = 0
  let retainedChars = 0
  let truncated = false
  const content = message.content.map((part, index) => {
    if (part.type !== "text") {
      return { type: "image" as const, omitted: true as const }
    }
    originalChars += part.text.length
    const retained =
      maxChars !== undefined && part.text.length > maxChars
        ? part.text.slice(0, maxChars)
        : part.text
    retainedChars += retained.length
    const partTruncated = retained.length !== part.text.length
    truncated ||= partTruncated
    parts.push({
      index,
      originalChars: part.text.length,
      retainedChars: retained.length
    })
    return {
      type: "text" as const,
      text: retained,
      truncated: partTruncated
    }
  })
  return {
    content,
    truncated,
    ...(truncated && maxChars !== undefined
      ? {
          truncation: {
            policy: "toolResultTextMaxChars",
            maxChars,
            originalChars,
            retainedChars,
            parts
          } satisfies SessionLogTruncationMetadata
        }
      : {})
  }
}

const replaceToolResultText = (
  entry: RuntimeJournalEntry & { readonly type: "message" },
  content: ReadonlyArray<SessionLogToolContent>
): Record<string, unknown> => {
  const projected = cloneJson(entry) as unknown as Record<string, unknown>
  const message = projected.message as {
    content: Array<Record<string, unknown>>
  }
  let textIndex = 0
  message.content = message.content.map((part) => {
    if (part.type !== "text") return { type: "image", omitted: true }
    const projectedPart = content[textIndex]
    textIndex += 1
    return projectedPart?.type === "text"
      ? { ...part, text: projectedPart.text }
      : part
  })
  return projected
}

const projectMessageFields = (
  message: AgentMessage,
  options: SessionLogProjectionOptions
): {
  readonly role: string
  readonly content: string | undefined
  readonly truncated: boolean
  readonly truncation?: SessionLogTruncationMetadata
  readonly toolContent?: ReadonlyArray<SessionLogToolContent>
} => {
  if (message.role !== "toolResult") {
    return {
      role: message.role,
      content: messageText(message),
      truncated: false
    }
  }
  const projected = projectToolResultContent(
    message,
    options.toolResultTextMaxChars
  )
  return {
    role: message.role,
    content: projected.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join(""),
    truncated: projected.truncated,
    truncation: projected.truncation,
    toolContent: projected.content
  }
}

/** Projects one exact runtime journal entry into a Pi-aligned SessionLogs record. */
export const projectRuntimeJournalEntryToSessionLog = (
  entry: RuntimeJournalEntry,
  sequence: number,
  options: SessionLogProjectionOptions = {}
): SessionLogRecord => {
  const base = {
    sequence,
    entryId: entry.id,
    parentEntryId: entry.parentId,
    entryAt: entry.timestamp
  }
  switch (entry.type) {
    case "message": {
      const projected = projectMessageFields(entry.message, options)
      const rawEntry =
        entry.message.role === "toolResult" &&
        projected.toolContent !== undefined
          ? replaceToolResultText(entry, projected.toolContent)
          : cloneRecord(entry)
      return {
        ...base,
        entryType: "message",
        role: projected.role,
        content: projected.content,
        rawEntry,
        truncated: projected.truncated,
        truncation: projected.truncation
      }
    }
    case "custom_message": {
      const content = textParts(entry.content)
      return {
        ...base,
        entryType: "custom_message",
        customType: entry.customType,
        role: "user",
        content,
        rawEntry: cloneRecord(entry),
        truncated: false
      }
    }
    case "custom":
      return {
        ...base,
        entryType: "custom",
        customType: entry.customType,
        rawEntry: cloneRecord(entry),
        truncated: false
      }
    case "usage":
      return {
        ...base,
        entryType: "usage",
        content: entry.note ?? `${entry.kind} ${entry.provider}/${entry.model}`,
        rawEntry: cloneRecord(entry),
        truncated: false
      }
    case "model_change":
      return {
        ...base,
        entryType: "model_change",
        content: `${entry.provider}/${entry.modelId}`,
        rawEntry: cloneRecord(entry),
        truncated: false
      }
    case "thinking_level_change":
      return {
        ...base,
        entryType: "thinking_level_change",
        content: entry.thinkingLevel,
        rawEntry: cloneRecord(entry),
        truncated: false
      }
  }
}

/** Projects ordered runtime journal entries and assigns monotonic sequence numbers. */
export const projectRuntimeJournalEntriesToSessionLogs = (
  entries: ReadonlyArray<RuntimeJournalEntry>,
  options: SessionLogProjectionOptions = {},
  firstSequence = 1
): ReadonlyArray<SessionLogRecord> =>
  entries.map((entry, index) =>
    projectRuntimeJournalEntryToSessionLog(
      entry,
      firstSequence + index,
      options
    )
  )

const eventMessage = (event: RuntimeSessionEvent): AgentMessage | undefined => {
  switch (event.raw.type) {
    case "message_start":
    case "message_end":
    case "message_update":
    case "turn_end":
      return event.raw.message
    default:
      return undefined
  }
}

/** Projects one live runtime event into an extension-authored SessionLogs record. */
export const projectRuntimeSessionEvent = (
  event: RuntimeSessionEvent,
  sequence: number,
  options: SessionLogProjectionOptions = {}
): SessionLogRecord => {
  const message = eventMessage(event)
  const messageFields =
    message === undefined ? undefined : projectMessageFields(message, options)
  const customType = `ds-tag.runtime.${event.type}`
  const data: Record<string, unknown> = {
    eventType: event.type,
    ...(event.textDelta === undefined ? {} : { textDelta: event.textDelta }),
    ...(event.messageRole === undefined
      ? {}
      : { messageRole: event.messageRole }),
    ...(event.toolName === undefined ? {} : { toolName: event.toolName }),
    ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
    ...(event.isError === undefined ? {} : { isError: event.isError }),
    ...(event.errorMessage === undefined
      ? {}
      : { errorMessage: event.errorMessage }),
    ...(event.aborted === undefined ? {} : { aborted: event.aborted }),
    ...(messageFields?.toolContent === undefined
      ? {}
      : { toolContent: messageFields.toolContent })
  }
  const entryId = `runtime-event-${sequence}`
  const entryAt = options.eventEntryAt ?? new Date().toISOString()
  const rawEntry: Record<string, unknown> = {
    type: "custom",
    id: entryId,
    parentId: null,
    timestamp: entryAt,
    customType,
    data
  }
  return {
    sequence,
    entryId,
    parentEntryId: null,
    entryType: "custom",
    customType,
    role: messageFields?.role,
    content:
      event.errorMessage ??
      messageFields?.content ??
      event.textDelta ??
      event.toolName,
    rawEntry,
    truncated: messageFields?.truncated ?? false,
    truncation: messageFields?.truncation,
    entryAt
  }
}

/** Projects an ordered live event batch and assigns monotonic sequence numbers. */
export const projectRuntimeSessionEvents = (
  events: ReadonlyArray<RuntimeSessionEvent>,
  options: SessionLogProjectionOptions = {},
  firstSequence = 1
): ReadonlyArray<SessionLogRecord> =>
  events.map((event, index) =>
    projectRuntimeSessionEvent(event, firstSequence + index, options)
  )

/** Callback seam receiving projected SessionLogs records without owning storage. */
export type SessionLogProjectionSink = (
  records: ReadonlyArray<SessionLogRecord>
) => void | Promise<void>
