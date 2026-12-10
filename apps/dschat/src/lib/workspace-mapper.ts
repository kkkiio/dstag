import type {
  AgentSessionDto,
  AssignmentDto,
  ChannelDto,
  ConversationItemDto,
  ThreadDto,
  WorkspaceDto
} from "./api.js"
import type {
  ConversationItem,
  ThreadView,
  WorkspaceViewModel
} from "../types/workspace.js"

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit"
})

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit"
})

const dateTimeYearFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit"
})

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function isYesterday(date: Date, now: Date): boolean {
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  return isSameDay(date, yesterday)
}

/**
 * Formats an ISO timestamp for conversation display.
 * Returns a time for same-day items, "Yesterday, HH:MM" for the previous day,
 * and a full date-time for older items. Falls back to the raw string on parse failure.
 */
export function formatCreatedAtLabel(iso: string, now = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso

  if (isSameDay(date, now)) return timeFormatter.format(date)
  if (isYesterday(date, now)) {
    return `Yesterday, ${timeFormatter.format(date)}`
  }
  return date.getFullYear() === now.getFullYear()
    ? dateTimeFormatter.format(date)
    : dateTimeYearFormatter.format(date)
}

/** Maps a ConversationItemDto to a display item with a localized timestamp label. */
export function mapConversationItem(
  dto: ConversationItemDto,
  now = new Date()
): ConversationItem {
  return {
    id: dto.id,
    channelId: dto.channelId,
    threadId: dto.threadId,
    authorId: dto.authorId,
    createdAtLabel: formatCreatedAtLabel(dto.createdAt, now),
    body: dto.body,
    kind: dto.kind,
    sourceLabel: dto.sourceLabel,
    domainRefs: dto.domainRefs,
    approval: dto.approval
      ? { ...dto.approval, actions: dto.approval.actions ?? [] }
      : undefined
  }
}

/** Maps a ThreadDto to a ThreadView with the root item first and replies in order. */
export function mapThread(dto: ThreadDto, now = new Date()): ThreadView {
  return {
    id: dto.id,
    channelId: dto.channelId,
    sourceLabel: dto.sourceLabel,
    status: dto.status,
    root: mapConversationItem(dto.root, now),
    replies: (dto.replies ?? []).map((reply) =>
      mapConversationItem(reply, now)
    ),
    subscriberTicketIds: dto.subscriberTicketIds ?? []
  }
}

function mapChannel(dto: ChannelDto) {
  return {
    id: dto.id,
    name: dto.name,
    topic: dto.topic,
    privacy: dto.privacy,
    memberCount: dto.memberCount,
    unreadCount: dto.unreadCount,
    mentionCount: dto.mentionCount,
    sourceLabels: dto.sourceLabels ?? []
  }
}

function mapAgentSession(dto: AgentSessionDto) {
  return {
    id: dto.id,
    channelId: dto.channelId,
    displayName: dto.displayName,
    role: dto.role,
    status: dto.status,
    summary: dto.summary,
    currentAssignmentId: dto.currentAssignmentId
  }
}

function mapAssignment(dto: AssignmentDto) {
  return {
    id: dto.id,
    ticketId: dto.ticketId,
    ticketTitle: dto.ticketTitle,
    agentSessionId: dto.agentSessionId,
    channelId: dto.channelId,
    threadId: dto.threadId,
    state: dto.state,
    reportState: dto.reportState,
    reportSummary: dto.reportSummary ?? "",
    mandateScope: dto.mandateScope ?? ""
  }
}

/** Maps the GET /api/workspace payload into the UI workspace view model. */
export function mapWorkspace(
  dto: WorkspaceDto,
  now = new Date()
): WorkspaceViewModel {
  const threadsByChannel: Record<string, ThreadView[]> = {}
  for (const [channelId, threads] of Object.entries(
    dto.threadsByChannel ?? {}
  )) {
    threadsByChannel[channelId] = (threads ?? []).map((thread) =>
      mapThread(thread, now)
    )
  }

  return {
    channels: (dto.channels ?? []).map(mapChannel),
    threadsByChannel,
    agentSessions: (dto.agentSessions ?? []).map(mapAgentSession),
    assignments: (dto.assignments ?? []).map(mapAssignment)
  }
}
