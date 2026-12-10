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

export interface RouterAcknowledgementInput {
  id: string
  channelId: string
  threadId: string
  evalId: string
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

/** Creates the local Router acknowledgement shown when a user explicitly addresses an agent. */
export function buildRouterAcknowledgement(
  input: RouterAcknowledgementInput
): ConversationItem {
  return {
    id: input.id,
    channelId: input.channelId,
    threadId: input.threadId,
    authorId: "router",
    createdAtLabel: input.createdAtLabel,
    body: "On it — I'll review this and post updates in this thread.",
    kind: "outbox",
    sourceLabel: "web-chat",
    domainRefs: {
      evalId: input.evalId
    }
  }
}

/** Returns whether composer text explicitly asks the local mock Router or worker to react. */
export function shouldAcknowledgeWithRouter(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  return (
    normalized.includes("@router") ||
    normalized.includes("@devin") ||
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
