import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core"
import type { RuntimeJournalEntry } from "./RuntimeJournal.js"
import type { RuntimeSessionEvent } from "./RuntimeSession.js"

/** Configuration for projecting runtime events into SessionLogs-shaped records. */
export interface SessionLogProjectionOptions {
  readonly toolResultTextMaxChars?: number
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

/**
 * Semantic SessionLogs record derived from runtime execution events.
 *
 * This shape intentionally omits pi-agent-core's raw event object. It is safe
 * to persist or export after applying projection policy, unlike the runtime
 * journal, which remains exact and untrimmed.
 */
export interface SessionLogRecord {
  readonly sequence: number
  readonly eventType: RuntimeSessionEvent["type"] | RuntimeJournalEntry["type"]
  readonly kind:
    | "lifecycle"
    | "message"
    | "assistant_delta"
    | "tool_call"
    | "tool_result"
    | "error"
  readonly role?: AgentMessage["role"] | undefined
  readonly text?: string | undefined
  readonly toolName?: string | undefined
  readonly toolCallId?: string | undefined
  readonly isError?: boolean | undefined
  readonly errorMessage?: string | undefined
  readonly content?: ReadonlyArray<SessionLogToolContent> | undefined
  readonly modelProvider?: string | undefined
  readonly modelId?: string | undefined
  readonly thinkingLevel?: ThinkingLevel | undefined
  readonly truncated: boolean
}

const projectToolResultContent = (
  message: AgentMessage,
  maxChars: number | undefined
): {
  readonly content: ReadonlyArray<SessionLogToolContent>
  readonly truncated: boolean
} => {
  if (message.role !== "toolResult") return { content: [], truncated: false }
  let truncated = false
  const content = message.content.map((part) => {
    if (part.type !== "text")
      return { type: "image" as const, omitted: true as const }
    if (maxChars !== undefined && part.text.length > maxChars) {
      truncated = true
      return {
        type: "text" as const,
        text: part.text.slice(0, maxChars),
        truncated: true
      }
    }
    return { type: "text" as const, text: part.text, truncated: false }
  })
  return { content, truncated }
}

const messageText = (message: AgentMessage): string | undefined => {
  if (message.role === "user") {
    return typeof message.content === "string"
      ? message.content
      : message.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("")
  }
  if (message.role === "system") {
    return typeof message.content === "string"
      ? message.content
      : message.content.map((part) => part.text).join("")
  }
  if (message.role === "assistant") {
    return message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("")
  }
  return undefined
}

const projectMessageRecord = (
  base: {
    readonly sequence: number
    readonly eventType:
      RuntimeSessionEvent["type"] | RuntimeJournalEntry["type"]
    readonly truncated: boolean
  },
  message: AgentMessage,
  options: SessionLogProjectionOptions
): SessionLogRecord => {
  if (message.role === "toolResult") {
    const projected = projectToolResultContent(
      message,
      options.toolResultTextMaxChars
    )
    return {
      ...base,
      kind: "tool_result",
      role: message.role,
      toolName: message.toolName,
      toolCallId: message.toolCallId,
      isError: message.isError,
      content: projected.content,
      truncated: projected.truncated
    }
  }
  return {
    ...base,
    kind: "message",
    role: message.role,
    text: messageText(message),
    errorMessage:
      message.role === "assistant" ? message.errorMessage : undefined
  }
}

/** Projects one runtime event into one semantic SessionLogs record. */
export const projectRuntimeSessionEvent = (
  event: RuntimeSessionEvent,
  sequence: number,
  options: SessionLogProjectionOptions = {}
): SessionLogRecord => {
  const base = {
    sequence,
    eventType: event.type,
    truncated: false
  }
  switch (event.raw.type) {
    case "message_start":
    case "message_end":
      return projectMessageRecord(base, event.raw.message, options)
    case "message_update":
      return {
        ...base,
        kind:
          event.raw.assistantMessageEvent.type === "text_delta"
            ? "assistant_delta"
            : "message",
        role: event.raw.message.role,
        text:
          event.raw.assistantMessageEvent.type === "text_delta"
            ? event.raw.assistantMessageEvent.delta
            : undefined,
        errorMessage:
          event.raw.message.role === "assistant"
            ? event.raw.message.errorMessage
            : undefined
      }
    case "tool_execution_start":
    case "tool_execution_update":
      return {
        ...base,
        kind: "tool_call",
        toolName: event.raw.toolName,
        toolCallId: event.raw.toolCallId
      }
    case "tool_execution_end":
      return {
        ...base,
        kind: "tool_result",
        toolName: event.raw.toolName,
        toolCallId: event.raw.toolCallId,
        isError: event.raw.isError
      }
    case "turn_end":
      return {
        ...base,
        kind:
          event.raw.message.role === "assistant" &&
          event.raw.message.errorMessage !== undefined
            ? "error"
            : "lifecycle",
        role: event.raw.message.role,
        text: messageText(event.raw.message),
        errorMessage:
          event.raw.message.role === "assistant"
            ? event.raw.message.errorMessage
            : undefined
      }
    case "agent_end":
      return {
        ...base,
        kind: event.errorMessage === undefined ? "lifecycle" : "error",
        errorMessage: event.errorMessage
      }
    default:
      return { ...base, kind: "lifecycle" }
  }
}

/** Projects an ordered event batch and assigns monotonic sequence numbers. */
export const projectRuntimeSessionEvents = (
  events: ReadonlyArray<RuntimeSessionEvent>,
  options: SessionLogProjectionOptions = {},
  firstSequence = 0
): ReadonlyArray<SessionLogRecord> =>
  events.map((event, index) =>
    projectRuntimeSessionEvent(event, firstSequence + index, options)
  )

/**
 * Projects one exact runtime journal entry into a semantic SessionLogs record.
 *
 * Message content is read from the committed entry but is never mutated. Tool
 * result text is truncated only in the returned projection.
 */
export const projectRuntimeJournalEntryToSessionLog = (
  entry: RuntimeJournalEntry,
  sequence: number,
  options: SessionLogProjectionOptions = {}
): SessionLogRecord => {
  const base = {
    sequence,
    eventType: entry.type,
    truncated: false
  }
  switch (entry.type) {
    case "message":
      return projectMessageRecord(base, entry.message, options)
    case "model_change":
      return {
        ...base,
        kind: "lifecycle",
        modelProvider: entry.provider,
        modelId: entry.modelId
      }
    case "thinking_level_change":
      return {
        ...base,
        kind: "lifecycle",
        thinkingLevel: entry.thinkingLevel
      }
  }
}

/** Projects ordered runtime journal entries and assigns monotonic sequence numbers. */
export const projectRuntimeJournalEntriesToSessionLogs = (
  entries: ReadonlyArray<RuntimeJournalEntry>,
  options: SessionLogProjectionOptions = {},
  firstSequence = 0
): ReadonlyArray<SessionLogRecord> =>
  entries.map((entry, index) =>
    projectRuntimeJournalEntryToSessionLog(
      entry,
      firstSequence + index,
      options
    )
  )

/** Callback seam receiving projected SessionLogs records without owning storage. */
export type SessionLogProjectionSink = (
  records: ReadonlyArray<SessionLogRecord>
) => void | Promise<void>
