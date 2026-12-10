import type {
  AgentSessionView,
  ApprovalStatus,
  AssignmentView,
  ConversationItem,
  ReactionView,
  ThreadView,
  WorkspaceViewModel
} from "../types/workspace.js"

export interface CreateUserThreadInput {
  id: string
  itemId: string
  channelId: string
  authorId: string
  body: string
  createdAtLabel: string
  sourceLabel?: string
}

export interface CreateUserReplyInput {
  id: string
  channelId: string
  threadId: string
  authorId: string
  body: string
  createdAtLabel: string
}

export interface ResolveApprovalInput {
  channelId: string
  threadId: string
  itemId: string
  resolution: Exclude<ApprovalStatus, "pending">
  actorName: string
  replyId: string
  createdAtLabel: string
}

export interface AgentStatusItem {
  id: string
  label: string
  detail: string
  tone: "healthy" | "active" | "waiting" | "attention" | "idle"
  assignmentId?: string
  channelId?: string
  threadId?: string
}

/**
 * Creates a local Thread whose root display item is a human Trigger projection.
 * The input identifiers are supplied by the caller so tests and id allocation remain deterministic.
 */
export function createUserThread(input: CreateUserThreadInput): ThreadView {
  const sourceLabel = input.sourceLabel ?? "web-chat"

  return {
    id: input.id,
    channelId: input.channelId,
    sourceLabel,
    status: "active",
    root: {
      id: input.itemId,
      channelId: input.channelId,
      threadId: input.id,
      authorId: input.authorId,
      createdAtLabel: input.createdAtLabel,
      body: input.body,
      kind: "trigger",
      sourceLabel
    },
    replies: [],
    subscriberTicketIds: []
  }
}

/** Creates a local human Trigger projection for insertion into an existing Thread. */
export function createUserReply(input: CreateUserReplyInput): ConversationItem {
  return {
    id: input.id,
    channelId: input.channelId,
    threadId: input.threadId,
    authorId: input.authorId,
    createdAtLabel: input.createdAtLabel,
    body: input.body,
    kind: "trigger",
    sourceLabel: "web-chat"
  }
}

const AGENT_HANDLE_PATTERN = /(^|\s)@(ds|router|devin)\b/i

/**
 * Returns whether composer text explicitly hands work to an agent.
 * `@ds` is the primary handoff handle; `@router` and `@devin` remain
 * recognized only as backwards-compatible input.
 */
export function shouldHandoffToAgent(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  return (
    AGENT_HANDLE_PATTERN.test(normalized) ||
    normalized.startsWith("/assign") ||
    normalized.startsWith("/agent")
  )
}

/** Clears unread and mention counts for the selected Channel while leaving all other state unchanged. */
export function markChannelRead(
  workspace: WorkspaceViewModel,
  channelId: string
): WorkspaceViewModel {
  return {
    ...workspace,
    channels: workspace.channels.map((channel) =>
      channel.id === channelId
        ? { ...channel, unreadCount: 0, mentionCount: 0 }
        : channel
    )
  }
}

/** Appends a Thread to its Channel and preserves the existing order of all other Threads. */
export function appendThread(
  workspace: WorkspaceViewModel,
  thread: ThreadView
): WorkspaceViewModel {
  const threads = workspace.threadsByChannel[thread.channelId] ?? []

  return {
    ...workspace,
    threadsByChannel: {
      ...workspace.threadsByChannel,
      [thread.channelId]: [...threads, thread]
    }
  }
}

/**
 * Appends a display item to a Thread.
 * Returns the input workspace unchanged when the target Channel or Thread does not exist.
 */
export function appendReply(
  workspace: WorkspaceViewModel,
  channelId: string,
  threadId: string,
  reply: ConversationItem
): WorkspaceViewModel {
  const threads = workspace.threadsByChannel[channelId]
  if (!threads?.some((thread) => thread.id === threadId)) return workspace

  return {
    ...workspace,
    threadsByChannel: {
      ...workspace.threadsByChannel,
      [channelId]: threads.map((thread) =>
        thread.id === threadId
          ? { ...thread, replies: [...thread.replies, reply] }
          : thread
      )
    }
  }
}

function nextReactions(
  reactions: ReactionView[],
  emoji: string
): ReactionView[] {
  const existing = reactions.find((reaction) => reaction.emoji === emoji)
  if (!existing) {
    return [...reactions, { emoji, count: 1, active: true }]
  }

  return reactions
    .map((reaction) =>
      reaction.emoji === emoji
        ? {
            ...reaction,
            count: reaction.active ? reaction.count - 1 : reaction.count + 1,
            active: !reaction.active
          }
        : reaction
    )
    .filter((reaction) => reaction.count > 0)
}

function toggleItemReaction(
  item: ConversationItem,
  itemId: string,
  emoji: string
): ConversationItem {
  if (item.id !== itemId) return item

  return {
    ...item,
    reactions: nextReactions(item.reactions ?? [], emoji)
  }
}

/** Toggles the current user's reaction on a root or reply display item. */
export function toggleReaction(
  workspace: WorkspaceViewModel,
  channelId: string,
  itemId: string,
  emoji: string
): WorkspaceViewModel {
  const threads = workspace.threadsByChannel[channelId]
  if (!threads) return workspace

  return {
    ...workspace,
    threadsByChannel: {
      ...workspace.threadsByChannel,
      [channelId]: threads.map((thread) => ({
        ...thread,
        root: toggleItemReaction(thread.root, itemId, emoji),
        replies: thread.replies.map((reply) =>
          toggleItemReaction(reply, itemId, emoji)
        )
      }))
    }
  }
}

/** Filters Threads by message text or domain reference ids using a case-insensitive substring match. */
export function filterThreads(
  threads: ThreadView[],
  query: string
): ThreadView[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return threads

  const matches = (item: ConversationItem) => {
    const refs = Object.values(item.domainRefs ?? {})
    return [item.body, item.kind, item.sourceLabel, ...refs].some((value) =>
      Boolean(value?.toLowerCase().includes(normalized))
    )
  }

  return threads.filter(
    (thread) => matches(thread.root) || thread.replies.some(matches)
  )
}

function assignmentTone(assignment: AssignmentView): AgentStatusItem["tone"] {
  if (assignment.reportState === "waiting") return "waiting"
  if (
    assignment.reportState === "blocked" ||
    assignment.reportState === "failed"
  ) {
    return "attention"
  }
  if (assignment.reportState === "dropped" || assignment.state === "ended") {
    return "idle"
  }
  return "active"
}

function sessionTone(session: AgentSessionView): AgentStatusItem["tone"] {
  if (session.status === "running") return "healthy"
  if (session.status === "waiting") return "waiting"
  if (session.status === "failed") return "attention"
  return "idle"
}

/**
 * Builds compact status-strip rows from AgentSessions and their current Assignments.
 * At most two assignment rows are included so the horizontal strip remains glanceable.
 */
export function buildAgentStatusItems(
  agentSessions: AgentSessionView[],
  assignments: AssignmentView[]
): AgentStatusItem[] {
  const router = agentSessions.find((session) => session.role === "router")
  const routerItems: AgentStatusItem[] = router
    ? [
        {
          id: router.id,
          label: `Router ${router.status}`,
          detail: router.summary,
          tone: sessionTone(router)
        }
      ]
    : []

  const assignmentItems = assignments
    .filter((assignment) => assignment.state !== "ended")
    .slice(0, 2)
    .map((assignment) => ({
      id: assignment.id,
      label: `${assignment.ticketId} ${assignment.reportState ?? assignment.state}`,
      detail: assignment.reportSummary,
      tone: assignmentTone(assignment),
      assignmentId: assignment.id,
      channelId: assignment.channelId,
      threadId: assignment.threadId
    }))

  return [...routerItems, ...assignmentItems].slice(0, 3)
}

/** Counts Assignments whose latest report is waiting on a human decision. */
export function countWaitingAssignments(assignments: AssignmentView[]): number {
  return assignments.filter(
    (assignment) =>
      assignment.state !== "ended" && assignment.reportState === "waiting"
  ).length
}

function updateApprovalOnItem(
  item: ConversationItem,
  input: ResolveApprovalInput
): ConversationItem {
  if (item.id !== input.itemId || !item.approval) return item

  return {
    ...item,
    approval: {
      ...item.approval,
      status: input.resolution,
      resolutionLabel: `${input.actorName} ${input.resolution} at ${input.createdAtLabel}`
    }
  }
}

/**
 * Resolves a pending Mandate approval, appends a Router update, and projects the matching Assignment/session state.
 * Returns the input workspace unchanged when the approval is missing or has already been resolved.
 */
export function resolveApproval(
  workspace: WorkspaceViewModel,
  input: ResolveApprovalInput
): WorkspaceViewModel {
  const threads = workspace.threadsByChannel[input.channelId]
  const thread = threads?.find((candidate) => candidate.id === input.threadId)
  if (!thread) return workspace

  const item =
    thread.root.id === input.itemId
      ? thread.root
      : thread.replies.find((reply) => reply.id === input.itemId)
  if (!item?.approval || item.approval.status !== "pending") return workspace

  const approved = input.resolution === "approved"
  const assignment = workspace.assignments.find(
    (candidate) => candidate.id === item.approval?.assignmentId
  )
  const assignmentSummary = approved
    ? "Approved — execution started"
    : `Rejected by ${input.actorName}`
  const resolutionReply: ConversationItem = {
    id: input.replyId,
    channelId: input.channelId,
    threadId: input.threadId,
    authorId: "router",
    createdAtLabel: input.createdAtLabel,
    body: approved
      ? `${input.actorName} approved this request. Work on ${item.approval.ticketId} has started.`
      : `${input.actorName} rejected this request. Work on ${item.approval.ticketId} will not proceed.`,
    kind: "mandate",
    sourceLabel: item.sourceLabel,
    domainRefs: {
      ...item.domainRefs,
      ticketId: item.approval.ticketId,
      assignmentId: item.approval.assignmentId
    }
  }

  const nextThreads = (threads ?? []).map((candidate) => {
    if (candidate.id !== input.threadId) return candidate

    return {
      ...candidate,
      root: updateApprovalOnItem(candidate.root, input),
      replies: [
        ...candidate.replies.map((reply) => updateApprovalOnItem(reply, input)),
        resolutionReply
      ]
    }
  })

  return {
    ...workspace,
    threadsByChannel: {
      ...workspace.threadsByChannel,
      [input.channelId]: nextThreads
    },
    assignments: workspace.assignments.map((candidate) => {
      if (candidate.id !== item.approval?.assignmentId) return candidate

      return approved
        ? {
            ...candidate,
            state: "running",
            reportState: "progress",
            reportSummary: assignmentSummary
          }
        : {
            ...candidate,
            state: "ended",
            reportState: "dropped",
            reportSummary: assignmentSummary
          }
    }),
    agentSessions: workspace.agentSessions.map((session) => {
      if (!assignment || session.id !== assignment.agentSessionId) {
        return session
      }

      return {
        ...session,
        status: approved ? "running" : "idle",
        summary: assignmentSummary,
        currentAssignmentId: approved ? assignment.id : undefined
      }
    })
  }
}

export interface ReadBaseline {
  unread: number
  mention: number
}

/**
 * An optimistic send that is awaiting or reconciling against server state.
 * `threadId` and `item.id` hold local ids until the POST confirms, then hold
 * the server-assigned ids so polling can deduplicate them.
 */
export interface PendingSend {
  clientMutationId: string
  kind: "thread" | "reply"
  channelId: string
  threadId: string
  item: ConversationItem
  optimisticThread?: ThreadView
}

/**
 * Client-local state layered on top of the polled server workspace.
 * Reactions, read markers, and approval resolutions are presentation-only
 * until the backend owns them; pending sends are dropped once the server
 * returns the confirmed Trigger or Thread.
 */
export interface LocalOverlay {
  pendingSends: PendingSend[]
  readBaselines: Record<string, ReadBaseline>
  resolutions: ResolveApprovalInput[]
  reactionOverrides: Record<string, ReactionView[]>
}

/** Combined workspace snapshot plus the local overlay applied on top of it. */
export interface WorkspaceSyncState {
  workspace: WorkspaceViewModel
  overlay: LocalOverlay
}

export const emptyWorkspace: WorkspaceViewModel = {
  channels: [],
  threadsByChannel: {},
  agentSessions: [],
  assignments: []
}

export const emptyOverlay: LocalOverlay = {
  pendingSends: [],
  readBaselines: {},
  resolutions: [],
  reactionOverrides: {}
}

export const initialSyncState: WorkspaceSyncState = {
  workspace: emptyWorkspace,
  overlay: emptyOverlay
}

/**
 * Queues an optimistic send and immediately reflects it in the workspace.
 * The send is confirmed or rolled back once the POST resolves.
 */
export function queuePendingSend(
  sync: WorkspaceSyncState,
  send: PendingSend
): WorkspaceSyncState {
  const workspace =
    send.kind === "thread" && send.optimisticThread
      ? appendThread(sync.workspace, send.optimisticThread)
      : appendReply(sync.workspace, send.channelId, send.threadId, send.item)

  return {
    workspace,
    overlay: {
      ...sync.overlay,
      pendingSends: [...sync.overlay.pendingSends, send]
    }
  }
}

function renamePendingSend(
  send: PendingSend,
  result: { threadId: string; triggerId: string }
): PendingSend {
  return {
    ...send,
    threadId: result.threadId,
    item: { ...send.item, id: result.triggerId, threadId: result.threadId },
    optimisticThread: send.optimisticThread
      ? {
          ...send.optimisticThread,
          id: result.threadId,
          root: {
            ...send.optimisticThread.root,
            id: result.triggerId,
            threadId: result.threadId
          }
        }
      : undefined
  }
}

/**
 * Rewrites an optimistic send's local ids to the server-assigned ids in both
 * the workspace and the pending queue, so the next poll replaces the
 * optimistic entry instead of duplicating it.
 */
export function confirmPendingSend(
  sync: WorkspaceSyncState,
  clientMutationId: string,
  result: { threadId: string; triggerId: string }
): WorkspaceSyncState {
  const send = sync.overlay.pendingSends.find(
    (candidate) => candidate.clientMutationId === clientMutationId
  )
  if (!send) return sync

  let workspace = sync.workspace
  if (send.kind === "thread") {
    const threads = workspace.threadsByChannel[send.channelId] ?? []
    workspace = {
      ...workspace,
      threadsByChannel: {
        ...workspace.threadsByChannel,
        [send.channelId]: threads.map((thread) =>
          thread.id === send.threadId
            ? {
                ...thread,
                id: result.threadId,
                root: {
                  ...thread.root,
                  id: result.triggerId,
                  threadId: result.threadId
                }
              }
            : thread
        )
      }
    }
  } else {
    const threads = workspace.threadsByChannel[send.channelId] ?? []
    workspace = {
      ...workspace,
      threadsByChannel: {
        ...workspace.threadsByChannel,
        [send.channelId]: threads.map((thread) =>
          thread.id === send.threadId
            ? {
                ...thread,
                replies: thread.replies.map((reply) =>
                  reply.id === send.item.id
                    ? { ...reply, id: result.triggerId }
                    : reply
                )
              }
            : thread
        )
      }
    }
  }

  return {
    workspace,
    overlay: {
      ...sync.overlay,
      pendingSends: sync.overlay.pendingSends.map((candidate) => {
        if (candidate.clientMutationId === clientMutationId) {
          return renamePendingSend(candidate, result)
        }
        if (
          send.kind === "thread" &&
          candidate.kind === "reply" &&
          candidate.threadId === send.threadId
        ) {
          return {
            ...candidate,
            threadId: result.threadId,
            item: { ...candidate.item, threadId: result.threadId }
          }
        }
        return candidate
      })
    }
  }
}

/** Removes a failed optimistic send and its placeholder content from the workspace. */
export function failPendingSend(
  sync: WorkspaceSyncState,
  clientMutationId: string
): WorkspaceSyncState {
  const send = sync.overlay.pendingSends.find(
    (candidate) => candidate.clientMutationId === clientMutationId
  )
  if (!send) return sync

  const threads = sync.workspace.threadsByChannel[send.channelId] ?? []
  const workspace =
    send.kind === "thread"
      ? {
          ...sync.workspace,
          threadsByChannel: {
            ...sync.workspace.threadsByChannel,
            [send.channelId]: threads.filter(
              (thread) => thread.id !== send.threadId
            )
          }
        }
      : {
          ...sync.workspace,
          threadsByChannel: {
            ...sync.workspace.threadsByChannel,
            [send.channelId]: threads.map((thread) =>
              thread.id === send.threadId
                ? {
                    ...thread,
                    replies: thread.replies.filter(
                      (reply) => reply.id !== send.item.id
                    )
                  }
                : thread
            )
          }
        }

  return {
    workspace,
    overlay: {
      ...sync.overlay,
      pendingSends: sync.overlay.pendingSends.filter(
        (candidate) => candidate.clientMutationId !== clientMutationId
      )
    }
  }
}

/**
 * Records the channel's unread and mention counts at the moment it is read,
 * so polling can subtract them and only surface activity that arrived later.
 */
export function recordChannelRead(
  overlay: LocalOverlay,
  channel: { id: string; unreadCount: number; mentionCount: number }
): LocalOverlay {
  return {
    ...overlay,
    readBaselines: {
      ...overlay.readBaselines,
      [channel.id]: {
        unread: channel.unreadCount,
        mention: channel.mentionCount
      }
    }
  }
}

function findItem(
  workspace: WorkspaceViewModel,
  channelId: string,
  itemId: string
): ConversationItem | undefined {
  for (const thread of workspace.threadsByChannel[channelId] ?? []) {
    if (thread.root.id === itemId) return thread.root
    const reply = thread.replies.find((candidate) => candidate.id === itemId)
    if (reply) return reply
  }
  return undefined
}

/** Toggles a reaction in the workspace and records the outcome as a local overlay. */
export function toggleReactionWithOverlay(
  sync: WorkspaceSyncState,
  channelId: string,
  itemId: string,
  emoji: string
): WorkspaceSyncState {
  const workspace = toggleReaction(sync.workspace, channelId, itemId, emoji)
  const item = findItem(workspace, channelId, itemId)
  if (!item) return { workspace, overlay: sync.overlay }

  return {
    workspace,
    overlay: {
      ...sync.overlay,
      reactionOverrides: {
        ...sync.overlay.reactionOverrides,
        [itemId]: item.reactions ?? []
      }
    }
  }
}

/**
 * Applies a local approval resolution and records it for replay over polled
 * data, keeping the approval card resolved until the server catches up.
 */
export function resolveApprovalWithOverlay(
  sync: WorkspaceSyncState,
  input: ResolveApprovalInput
): WorkspaceSyncState {
  const workspace = resolveApproval(sync.workspace, input)
  if (workspace === sync.workspace) return sync

  return {
    workspace,
    overlay: {
      ...sync.overlay,
      resolutions: [...sync.overlay.resolutions, input]
    }
  }
}

function withReactionOverride(item: ConversationItem, overlay: LocalOverlay) {
  const override = overlay.reactionOverrides[item.id]
  return override === undefined ? item : { ...item, reactions: override }
}

/**
 * Merges a freshly polled workspace with the local overlay.
 * Read baselines, optimistic sends, reaction toggles, and approval resolutions
 * are re-applied on top of server data; confirmed sends are dropped once the
 * server contains them so nothing is duplicated.
 */
export function reconcileWorkspace(
  server: WorkspaceViewModel,
  overlay: LocalOverlay
): WorkspaceSyncState {
  let workspace: WorkspaceViewModel = {
    ...server,
    channels: server.channels.map((channel) => {
      const baseline = overlay.readBaselines[channel.id]
      if (!baseline) return channel
      return {
        ...channel,
        unreadCount: Math.max(0, channel.unreadCount - baseline.unread),
        mentionCount: Math.max(0, channel.mentionCount - baseline.mention)
      }
    })
  }

  const pendingSends: PendingSend[] = []
  const pendingThreads = overlay.pendingSends.filter(
    (send) => send.kind === "thread"
  )
  const pendingReplies = overlay.pendingSends.filter(
    (send) => send.kind === "reply"
  )

  for (const send of pendingThreads) {
    const exists = (workspace.threadsByChannel[send.channelId] ?? []).some(
      (thread) => thread.id === send.threadId
    )
    if (exists) continue
    pendingSends.push(send)
    if (send.optimisticThread) {
      workspace = appendThread(workspace, send.optimisticThread)
    }
  }

  for (const send of pendingReplies) {
    const thread = (workspace.threadsByChannel[send.channelId] ?? []).find(
      (candidate) => candidate.id === send.threadId
    )
    if (!thread) {
      pendingSends.push(send)
      continue
    }
    const duplicated =
      thread.root.id === send.item.id ||
      thread.replies.some((reply) => reply.id === send.item.id)
    if (duplicated) continue
    pendingSends.push(send)
    workspace = appendReply(workspace, send.channelId, send.threadId, send.item)
  }

  const resolutions: ResolveApprovalInput[] = []
  for (const input of overlay.resolutions) {
    const next = resolveApproval(workspace, input)
    if (next !== workspace) {
      workspace = next
      resolutions.push(input)
    }
  }

  workspace = {
    ...workspace,
    threadsByChannel: Object.fromEntries(
      Object.entries(workspace.threadsByChannel).map(([channelId, threads]) => [
        channelId,
        threads.map((thread) => ({
          ...thread,
          root: withReactionOverride(thread.root, overlay),
          replies: thread.replies.map((reply) =>
            withReactionOverride(reply, overlay)
          )
        }))
      ])
    )
  }

  return {
    workspace,
    overlay: { ...overlay, pendingSends, resolutions }
  }
}
