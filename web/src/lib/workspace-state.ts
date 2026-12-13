import type {
  ConversationItem,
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
}

export interface CreateUserReplyInput {
  id: string
  channelId: string
  threadId: string
  authorId: string
  body: string
  createdAtLabel: string
}

/** Creates a local Thread whose root display item is a human Trigger projection. */
export function createUserThread(input: CreateUserThreadInput): ThreadView {
  return {
    id: input.id,
    channelId: input.channelId,
    status: "active",
    root: {
      id: input.itemId,
      channelId: input.channelId,
      threadId: input.id,
      authorId: input.authorId,
      createdAtLabel: input.createdAtLabel,
      body: input.body,
      kind: "trigger"
    },
    replies: [],
    agentDetails: []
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
    kind: "trigger"
  }
}

const AGENT_HANDLE_PATTERN = /(^|\s)@ds\b/i

/**
 * Returns whether composer text explicitly hands work to an agent.
 * `@ds` is the only user-facing handoff handle.
 */
export function shouldHandoffToAgent(text: string): boolean {
  return AGENT_HANDLE_PATTERN.test(text.trim())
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

/** Filters Threads by user-facing message text using a case-insensitive substring match. */
export function filterThreads(
  threads: ThreadView[],
  query: string
): ThreadView[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return threads

  const matches = (item: ConversationItem) =>
    item.body.toLowerCase().includes(normalized)

  return threads.filter(
    (thread) => matches(thread.root) || thread.replies.some(matches)
  )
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
 * Read markers are presentation-only until the backend owns them; pending
 * sends are dropped once the server returns the confirmed Trigger or Thread.
 */
export interface LocalOverlay {
  pendingSends: PendingSend[]
  readBaselines: Record<string, ReadBaseline>
}

/** Combined workspace snapshot plus the local overlay applied on top of it. */
export interface WorkspaceSyncState {
  workspace: WorkspaceViewModel
  overlay: LocalOverlay
}

export const emptyWorkspace: WorkspaceViewModel = {
  channels: [],
  threadsByChannel: {}
}

export const emptyOverlay: LocalOverlay = {
  pendingSends: [],
  readBaselines: {}
}

export const initialSyncState: WorkspaceSyncState = {
  workspace: emptyWorkspace,
  overlay: emptyOverlay
}

/** Queues an optimistic send and immediately reflects it in the workspace. */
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

function serverItemId(triggerId: string): string {
  return triggerId.startsWith("trigger-") ? triggerId : `trigger-${triggerId}`
}

function renamePendingSend(
  send: PendingSend,
  result: { threadId: string; triggerId: string }
): PendingSend {
  const itemId = serverItemId(result.triggerId)
  return {
    ...send,
    threadId: result.threadId,
    item: { ...send.item, id: itemId, threadId: result.threadId },
    optimisticThread: send.optimisticThread
      ? {
          ...send.optimisticThread,
          id: result.threadId,
          root: {
            ...send.optimisticThread.root,
            id: itemId,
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

  const itemId = serverItemId(result.triggerId)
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
                  id: itemId,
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
                  reply.id === send.item.id ? { ...reply, id: itemId } : reply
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

/**
 * Merges a freshly polled workspace with the local overlay.
 * Read baselines and optimistic sends are re-applied on top of server data;
 * confirmed sends are dropped once the server contains them so nothing is duplicated.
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

  return {
    workspace,
    overlay: { ...overlay, pendingSends }
  }
}
