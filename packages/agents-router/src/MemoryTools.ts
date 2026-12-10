import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core"
import type { JsonValue } from "@earendil-works/pi-ai"

/** Narrow promise-native memory operations exposed to Router memory tools. */
export interface RouterMemoryClient {
  listSessions(input: {
    readonly channelId?: string
    readonly agentId?: string
    readonly role?: "router" | "worker" | "watchdog"
    readonly cursor?: string
    readonly limit?: number
  }): Promise<unknown>
  searchLogs(input: {
    readonly query: string
    readonly sessionId?: string
    readonly entryAtFrom?: string
    readonly entryAtTo?: string
    readonly sequenceFrom?: number
    readonly sequenceTo?: number
    readonly limit?: number
  }): Promise<unknown>
  readLogs(input: {
    readonly sessionId: string
    readonly sequenceFrom?: number
    readonly sequenceTo?: number
    readonly limit?: number
  }): Promise<unknown>
}

const jsonValue = (value: unknown): JsonValue => {
  if (value === undefined) return null
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const toolResult = (value: unknown): AgentToolResult<unknown> => {
  const structured = jsonValue(value)
  return {
    content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
    details: value,
    structuredContent: structured
  }
}

const integer = { type: "integer", minimum: 1 } as const
const idString = { type: "string", pattern: "^[1-9]\\d*$" } as const

/**
 * Creates the three explicit Router memory tools backed by a narrow client.
 *
 * The factory does not add recall or context injection. It only exposes
 * `list_sessions`, `search_logs`, and `read_logs`; callers decide when the
 * Router invokes them. The client contract is intentionally independent of
 * pi-agent-core tool construction and of the control-plane Effect service.
 */
export const createRouterMemoryTools = (
  memory: RouterMemoryClient
): ReadonlyArray<AgentTool<any>> => [
  {
    name: "list_sessions",
    label: "List sessions",
    description:
      "List agent sessions with activity summaries, entry counts, latest previews, and cursor pagination.",
    parameters: {
      type: "object",
      properties: {
        channelId: idString,
        agentId: idString,
        role: { type: "string", enum: ["router", "worker", "watchdog"] },
        cursor: { type: "string" },
        limit: integer
      },
      additionalProperties: false
    },
    execute: async (_toolCallId, params) =>
      toolResult(await memory.listSessions(params ?? {}))
  },
  {
    name: "search_logs",
    label: "Search logs",
    description:
      "Search SessionLogs content with the fixed PostgreSQL full-text memory operation and optional session, time, sequence, and limit filters.",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1 },
        sessionId: idString,
        entryAtFrom: { type: "string", format: "date-time" },
        entryAtTo: { type: "string", format: "date-time" },
        sequenceFrom: integer,
        sequenceTo: integer,
        limit: integer
      },
      additionalProperties: false
    },
    execute: async (_toolCallId, params) =>
      toolResult(await memory.searchLogs(params))
  },
  {
    name: "read_logs",
    label: "Read logs",
    description:
      "Read SessionLogs entries for one session in ascending sequence order within an optional inclusive sequence window.",
    parameters: {
      type: "object",
      required: ["sessionId"],
      properties: {
        sessionId: idString,
        sequenceFrom: integer,
        sequenceTo: integer,
        limit: integer
      },
      additionalProperties: false
    },
    execute: async (_toolCallId, params) =>
      toolResult(await memory.readLogs(params))
  }
]
