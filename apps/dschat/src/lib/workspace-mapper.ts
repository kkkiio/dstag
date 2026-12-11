import type {
  ChannelDto,
  ConversationItemDto,
  ThreadDto,
  WorkspaceDto
} from "./api.js"
import type {
  ChannelSettingsView,
  ConversationItem,
  ThreadAgentDetailView,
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

const defaultSettings: ChannelSettingsView = {
  router: { enabled: true, prompt: "" },
  presentation: { agentDetailVisibility: "hidden" }
}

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

function isUserFacingKind(
  kind: ConversationItemDto["kind"]
): kind is ConversationItem["kind"] {
  return kind === "trigger" || kind === "outbox"
}

/** Maps a user-facing ConversationItemDto to a display item, returning null for internal items. */
export function mapConversationItem(
  dto: ConversationItemDto,
  now = new Date()
): ConversationItem | null {
  if (!isUserFacingKind(dto.kind)) return null
  return {
    id: dto.id,
    channelId: dto.channelId,
    threadId: dto.threadId,
    authorId: dto.authorId,
    createdAtLabel: formatCreatedAtLabel(dto.createdAt, now),
    body: dto.body,
    kind: dto.kind,
    reactions: dto.reactions?.map((reaction) => ({ ...reaction }))
  }
}

function mapAgentDetail(
  detail: ThreadDto["agentDetails"][number],
  now: Date
): ThreadAgentDetailView {
  return {
    id: detail.id,
    createdAtLabel: formatCreatedAtLabel(detail.createdAt, now),
    label: detail.label,
    ...(detail.detail === undefined ? {} : { detail: detail.detail }),
    tone: detail.tone
  }
}

/** Maps a ThreadDto to a clean ThreadView, dropping internal domain execution items. */
export function mapThread(dto: ThreadDto, now = new Date()): ThreadView | null {
  const root = mapConversationItem(dto.root, now)
  if (root === null) return null
  return {
    id: dto.id,
    channelId: dto.channelId,
    status: dto.status,
    root,
    replies: (dto.replies ?? [])
      .map((reply) => mapConversationItem(reply, now))
      .filter((reply): reply is ConversationItem => reply !== null),
    agentDetails: (dto.agentDetails ?? []).map((detail) =>
      mapAgentDetail(detail, now)
    )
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
    settings: dto.settings ?? defaultSettings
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
    threadsByChannel[channelId] = (threads ?? [])
      .map((thread) => mapThread(thread, now))
      .filter((thread): thread is ThreadView => thread !== null)
  }

  return {
    channels: (dto.channels ?? []).map(mapChannel),
    threadsByChannel
  }
}
