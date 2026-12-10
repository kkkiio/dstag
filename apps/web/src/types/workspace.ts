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

/** UI-local representation of a Channel configuration boundary. */
export interface ChannelView {
  id: string
  name: string
  topic: string
  privacy: ChannelPrivacy
  memberCount: number
  unreadCount: number
  mentionCount: number
  sourceLabels: string[]
}

export interface ReactionView {
  emoji: string
  count: number
  active?: boolean
}

export type ApprovalStatus = "pending" | "approved" | "rejected"

/** UI-local approval projection for a Mandate decision; it is not a server wire DTO. */
export interface ApprovalView {
  id: string
  title: string
  summary: string
  risk: "low" | "medium" | "high"
  actions: string[]
  expiresIn: string
  mandateScope: string
  ticketId: string
  assignmentId: string
  status: ApprovalStatus
  resolutionLabel?: string
}

export interface DomainRefs {
  sourceId?: string
  evalId?: string
  decisionId?: string
  mandateId?: string
  ticketId?: string
  assignmentId?: string
  outboxId?: string
}

export type ConversationItemKind =
  "trigger" | "outbox" | "eval" | "decision" | "mandate" | "assignment"

/** UI-local display item projected from Triggers, OutboxMessages, and agent state changes. */
export interface ConversationItem {
  id: string
  channelId: string
  threadId: string
  authorId: string
  createdAtLabel: string
  body: string
  kind: ConversationItemKind
  sourceLabel?: string
  domainRefs?: DomainRefs
  reactions?: ReactionView[]
  approval?: ApprovalView
}

export type ThreadStatus = "active" | "muted" | "closed"

/** UI-local Thread projection with the root item first and replies in time order. */
export interface ThreadView {
  id: string
  channelId: string
  sourceLabel: string
  status: ThreadStatus
  root: ConversationItem
  replies: ConversationItem[]
  subscriberTicketIds: string[]
}

export type AgentSessionRole = "router" | "worker" | "watchdog"

export type AgentSessionStatus =
  "idle" | "running" | "waiting" | "ended" | "failed"

/** UI-local AgentSession summary used by status surfaces. */
export interface AgentSessionView {
  id: string
  channelId: string
  displayName: string
  role: AgentSessionRole
  status: AgentSessionStatus
  summary: string
  currentAssignmentId?: string
}

export type AssignmentState = "pending" | "running" | "ended"

export type AssignmentReportState =
  "progress" | "waiting" | "ready" | "blocked" | "failed" | "dropped"

/** UI-local Assignment summary linked back to the Thread where work is visible. */
export interface AssignmentView {
  id: string
  ticketId: string
  ticketTitle: string
  agentSessionId: string
  channelId: string
  threadId: string
  state: AssignmentState
  reportState?: AssignmentReportState
  reportSummary: string
  mandateScope: string
}

/** UI-local workspace projection used by the mock client state reducer. */
export interface WorkspaceViewModel {
  channels: ChannelView[]
  threadsByChannel: Record<string, ThreadView[]>
  agentSessions: AgentSessionView[]
  assignments: AssignmentView[]
}
