/// <reference types="vite/client" />

export type AgentDetailVisibility = "hidden" | "thread"

export interface ChannelSettingsDto {
  router: {
    enabled: boolean
    prompt: string
  }
  presentation: {
    agentDetailVisibility: AgentDetailVisibility
  }
}

export interface ChannelSettingsPatch {
  router?: {
    enabled?: boolean
    prompt?: string
  }
  presentation?: {
    agentDetailVisibility?: AgentDetailVisibility
  }
}

export interface ChannelDto {
  id: string
  name: string
  topic: string
  privacy: "public" | "private"
  memberCount: number
  unreadCount: number
  mentionCount: number
  settings: ChannelSettingsDto
}

export interface ReactionDto {
  emoji: string
  count: number
  active?: boolean
}

export interface ConversationItemDto {
  id: string
  channelId: string
  threadId: string
  authorId: string
  createdAt: string
  body: string
  kind: "trigger" | "outbox"
  reactions?: ReactionDto[]
}

export interface ThreadAgentDetailDto {
  id: string
  createdAt: string
  label: string
  detail?: string
  tone: "neutral" | "active" | "success" | "warning" | "error"
}

export interface ThreadDto {
  id: string
  channelId: string
  status: "active" | "muted" | "closed"
  root: ConversationItemDto
  replies: ConversationItemDto[]
  agentDetails: ThreadAgentDetailDto[]
}

export interface WorkspaceDto {
  channels: ChannelDto[]
  threadsByChannel: Record<string, ThreadDto[]>
}

export interface SendTriggerResult {
  threadId: string
  triggerId: string
}

export interface ToggleReactionResult {
  itemId: string
  reactions: ReactionDto[]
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
  },

  toggleReaction(itemId: string, emoji: string): Promise<ToggleReactionResult> {
    return request<ToggleReactionResult>(
      `/api/conversation-items/${encodeURIComponent(itemId)}/reactions/toggle`,
      { method: "POST", body: JSON.stringify({ emoji }) }
    )
  },

  getChannelSettings(channelId: string): Promise<ChannelSettingsDto> {
    return request<ChannelSettingsDto>(
      `/api/channels/${encodeURIComponent(channelId)}/settings`
    )
  },

  updateChannelSettings(
    channelId: string,
    patch: ChannelSettingsPatch
  ): Promise<ChannelSettingsDto> {
    return request<ChannelSettingsDto>(
      `/api/channels/${encodeURIComponent(channelId)}/settings`,
      { method: "PATCH", body: JSON.stringify(patch) }
    )
  }
}
