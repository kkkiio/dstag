export type PresenceStatus = "online" | "away" | "dnd" | "offline"

export type ActorKind = "human" | "agent" | "system"

/** UI-local representation of a person, agent, or system identity shown in conversation. */
export interface ActorView {
  id: string
  name: string
  handle: string
  initials: string
  color: string
  role: string
  status: PresenceStatus
  kind: ActorKind
}

export type ChannelPrivacy = "public" | "private"

export type AgentDetailVisibility = "hidden" | "thread"

/** Channel-scoped router behavior and conversation presentation settings. */
export interface ChannelSettingsView {
  router: {
    enabled: boolean
    prompt: string
  }
  presentation: {
    agentDetailVisibility: AgentDetailVisibility
  }
}

/** UI-local representation of a Channel configuration boundary. */
export interface ChannelView {
  id: string
  name: string
  topic: string
  privacy: ChannelPrivacy
  memberCount: number
  unreadCount: number
  mentionCount: number
  settings: ChannelSettingsView
}

export interface ReactionView {
  emoji: string
  count: number
  active?: boolean
}

export type ConversationItemKind = "trigger" | "outbox"

/** UI-local display item for a human/source message or a user-facing agent reply. */
export interface ConversationItem {
  id: string
  channelId: string
  threadId: string
  authorId: string
  createdAtLabel: string
  body: string
  kind: ConversationItemKind
  reactions?: ReactionView[]
}

export type ThreadStatus = "active" | "muted" | "closed"

/** Concise agent activity detail shown only when a channel opts into thread details. */
export interface ThreadAgentDetailView {
  id: string
  createdAtLabel: string
  label: string
  detail?: string
  tone: "neutral" | "active" | "success" | "warning" | "error"
}

/** UI-local Thread projection with the root item first and user-facing replies in time order. */
export interface ThreadView {
  id: string
  channelId: string
  status: ThreadStatus
  root: ConversationItem
  replies: ConversationItem[]
  agentDetails: ThreadAgentDetailView[]
}

/** UI-local workspace projection used by the chat client. */
export interface WorkspaceViewModel {
  channels: ChannelView[]
  threadsByChannel: Record<string, ThreadView[]>
}
