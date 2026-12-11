/// <reference types="vite/client" />

export interface ChannelDto {
  id: string
  name: string
  topic: string
  privacy: "public" | "private"
  memberCount: number
  unreadCount: number
  mentionCount: number
  sourceLabels: string[]
}

export interface ApprovalDto {
  id: string
  title: string
  summary: string
  risk: "low" | "medium" | "high"
  actions: string[]
  expiresIn: string
  mandateScope: string
  ticketId: string
  assignmentId: string
  status: "pending" | "approved" | "rejected"
  resolutionLabel?: string
}

export interface DomainRefsDto {
  sourceId?: string
  evalId?: string
  decisionId?: string
  mandateId?: string
  ticketId?: string
  assignmentId?: string
  outboxId?: string
}

export interface ConversationItemDto {
  id: string
  channelId: string
  threadId: string
  authorId: string
  createdAt: string
  body: string
  kind: "trigger" | "outbox" | "eval" | "decision" | "mandate" | "assignment"
  sourceLabel?: string
  domainRefs?: DomainRefsDto
  approval?: ApprovalDto
}

export interface ThreadDto {
  id: string
  channelId: string
  sourceLabel: string
  status: "active" | "muted" | "closed"
  root: ConversationItemDto
  replies: ConversationItemDto[]
  subscriberTicketIds: string[]
}

export interface AgentSessionDto {
  id: string
  channelId: string
  displayName: string
  role: "router" | "worker" | "watchdog"
  status: "idle" | "running" | "waiting" | "ended" | "failed"
  summary: string
  currentAssignmentId?: string
}

export interface AssignmentDto {
  id: string
  ticketId: string
  ticketTitle: string
  agentSessionId: string
  channelId: string
  threadId: string
  state: "pending" | "running" | "ended"
  reportState?:
    "progress" | "waiting" | "ready" | "blocked" | "failed" | "dropped"
  reportSummary?: string
  mandateScope?: string
}

export interface WorkspaceDto {
  channels: ChannelDto[]
  threadsByChannel: Record<string, ThreadDto[]>
  agentSessions: AgentSessionDto[]
  assignments: AssignmentDto[]
}

export interface SendTriggerResult {
  threadId: string
  triggerId: string
}

/** Error thrown when an API request fails, carrying the HTTP status when one was received. */
export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number, options?: ErrorOptions) {
    super(message, options)
    this.name = "ApiError"
    this.status = status
  }
}

const apiBase = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "")

async function request<TResponse>(
  path: string,
  init?: RequestInit
): Promise<TResponse> {
  let response: Response
  try {
    response = await fetch(`${apiBase}${path}`, {
      credentials: "include",
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...init?.headers
      }
    })
  } catch (cause) {
    throw new ApiError("Could not reach the dstag server", 0, { cause })
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "")
    const suffix = detail ? `: ${detail.slice(0, 200)}` : ""
    throw new ApiError(
      `Request to ${path} failed with status ${response.status}${suffix}`,
      response.status
    )
  }

  if (response.status === 204) return undefined as TResponse
  return (await response.json()) as TResponse
}

/** Returns whether the server requires Better Auth sessions for workspace access. */
export async function getAuthStatus(): Promise<{ enabled: boolean }> {
  return request<{ enabled: boolean }>("/api/auth-status")
}

/**
 * Typed client for the dstag control-plane HTTP API.
 * Uses same-origin relative URLs; the Vite dev server proxies `/api` to the backend.
 */
export const workspaceApi = {
  getWorkspace(): Promise<WorkspaceDto> {
    return request<WorkspaceDto>("/api/workspace")
  },

  postChannelMessage(
    channelId: string,
    text: string
  ): Promise<SendTriggerResult> {
    return request<SendTriggerResult>(
      `/api/channels/${encodeURIComponent(channelId)}/messages`,
      { method: "POST", body: JSON.stringify({ text }) }
    )
  },

  postThreadReply(threadId: string, text: string): Promise<SendTriggerResult> {
    return request<SendTriggerResult>(
      `/api/threads/${encodeURIComponent(threadId)}/replies`,
      { method: "POST", body: JSON.stringify({ text }) }
    )
  }
}
