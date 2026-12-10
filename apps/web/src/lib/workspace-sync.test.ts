import { describe, expect, it } from "vitest"

import { initialWorkspace } from "../data/chat.js"
import type { ThreadView, WorkspaceViewModel } from "../types/workspace.js"
import {
  confirmPendingSend,
  createUserReply,
  createUserThread,
  emptyOverlay,
  failPendingSend,
  initialSyncState,
  markChannelRead,
  queuePendingSend,
  reconcileWorkspace,
  recordChannelRead,
  resolveApprovalWithOverlay,
  toggleReactionWithOverlay,
  type PendingSend,
  type WorkspaceSyncState
} from "./workspace-state.js"

function makeThreadSend(
  body = "hello",
  overrides: Partial<PendingSend> = {}
): PendingSend {
  const thread = createUserThread({
    id: "local-thread-1",
    itemId: "local-trg-1",
    channelId: "general",
    authorId: "you",
    body,
    createdAtLabel: "10:00 AM"
  })
  return {
    clientMutationId: "send-1",
    kind: "thread",
    channelId: "general",
    threadId: thread.id,
    item: thread.root,
    optimisticThread: thread,
    ...overrides
  }
}

function makeReplySend(threadId: string): PendingSend {
  const reply = createUserReply({
    id: "local-trg-2",
    channelId: "general",
    threadId,
    authorId: "you",
    body: "a reply",
    createdAtLabel: "10:01 AM"
  })
  return {
    clientMutationId: "send-2",
    kind: "reply",
    channelId: "general",
    threadId,
    item: reply
  }
}

function serverWorkspaceWithThread(
  threadId: string,
  triggerId: string,
  replyId?: string
): WorkspaceViewModel {
  const thread: ThreadView = {
    id: threadId,
    channelId: "general",
    sourceLabel: "web-chat",
    status: "active",
    root: {
      id: triggerId,
      channelId: "general",
      threadId,
      authorId: "you",
      createdAtLabel: "10:00 AM",
      body: "hello",
      kind: "trigger",
      sourceLabel: "web-chat"
    },
    replies: replyId
      ? [
          {
            id: replyId,
            channelId: "general",
            threadId,
            authorId: "you",
            createdAtLabel: "10:01 AM",
            body: "a reply",
            kind: "trigger",
            sourceLabel: "web-chat"
          }
        ]
      : [],
    subscriberTicketIds: []
  }
  return {
    ...initialWorkspace,
    threadsByChannel: {
      ...initialWorkspace.threadsByChannel,
      general: [...(initialWorkspace.threadsByChannel.general ?? []), thread]
    }
  }
}

describe("workspace sync", () => {
  it("shows an optimistic thread immediately and keeps it while pending", () => {
    const queued = queuePendingSend(initialSyncState, makeThreadSend())
    expect(
      queued.workspace.threadsByChannel.general?.some(
        (thread) => thread.id === "local-thread-1"
      )
    ).toBe(true)

    const reconciled = reconcileWorkspace(initialWorkspace, queued.overlay)
    expect(
      reconciled.workspace.threadsByChannel.general?.some(
        (thread) => thread.id === "local-thread-1"
      )
    ).toBe(true)
    expect(reconciled.overlay.pendingSends).toHaveLength(1)
  })

  it("renames optimistic ids on confirm and drops them once the server echoes them", () => {
    const queued = queuePendingSend(initialSyncState, makeThreadSend())
    const confirmed = confirmPendingSend(queued, "send-1", {
      threadId: "thread-42",
      triggerId: "trg-42"
    })

    const renamed = confirmed.workspace.threadsByChannel.general?.find(
      (thread) => thread.id === "thread-42"
    )
    expect(renamed?.root.id).toBe("trg-42")

    const server = serverWorkspaceWithThread("thread-42", "trg-42")
    const reconciled = reconcileWorkspace(server, confirmed.overlay)

    const general = reconciled.workspace.threadsByChannel.general ?? []
    expect(general.filter((thread) => thread.id === "thread-42")).toHaveLength(
      1
    )
    expect(
      general.filter((thread) => thread.id === "local-thread-1")
    ).toHaveLength(0)
    expect(reconciled.overlay.pendingSends).toHaveLength(0)
  })

  it("does not duplicate a confirmed reply once the server returns it", () => {
    const queued = queuePendingSend(
      initialSyncState,
      makeReplySend("thread-eval-92")
    )
    const confirmed = confirmPendingSend(queued, "send-2", {
      threadId: "thread-eval-92",
      triggerId: "trg-99"
    })

    const server: WorkspaceViewModel = {
      ...initialWorkspace,
      threadsByChannel: {
        ...initialWorkspace.threadsByChannel,
        general: (initialWorkspace.threadsByChannel.general ?? []).map(
          (thread) =>
            thread.id === "thread-eval-92"
              ? {
                  ...thread,
                  replies: [
                    ...thread.replies,
                    {
                      id: "trg-99",
                      channelId: "general",
                      threadId: "thread-eval-92",
                      authorId: "you",
                      createdAtLabel: "10:01 AM",
                      body: "a reply",
                      kind: "trigger" as const,
                      sourceLabel: "web-chat"
                    }
                  ]
                }
              : thread
        )
      }
    }
    const reconciled = reconcileWorkspace(server, confirmed.overlay)
    const target = reconciled.workspace.threadsByChannel.general?.find(
      (candidate) => candidate.id === "thread-eval-92"
    )

    expect(
      target?.replies.filter((reply) => reply.id === "trg-99")
    ).toHaveLength(1)
    expect(target?.replies.some((reply) => reply.id === "local-trg-2")).toBe(
      false
    )
    expect(reconciled.overlay.pendingSends).toHaveLength(0)
  })

  it("keeps an unconfirmed optimistic reply until the server catches up", () => {
    const queued = queuePendingSend(
      initialSyncState,
      makeReplySend("thread-eval-92")
    )
    const reconciled = reconcileWorkspace(initialWorkspace, queued.overlay)
    const target = reconciled.workspace.threadsByChannel.general?.find(
      (candidate) => candidate.id === "thread-eval-92"
    )

    expect(
      target?.replies.filter((reply) => reply.id === "local-trg-2")
    ).toHaveLength(1)
    expect(reconciled.overlay.pendingSends).toHaveLength(1)
  })

  it("retargets pending replies when their optimistic thread is confirmed", () => {
    let sync: WorkspaceSyncState = queuePendingSend(
      initialSyncState,
      makeThreadSend()
    )
    sync = queuePendingSend(sync, makeReplySend("local-thread-1"))
    sync = confirmPendingSend(sync, "send-1", {
      threadId: "thread-42",
      triggerId: "trg-42"
    })

    const replySend = sync.overlay.pendingSends.find(
      (send) => send.clientMutationId === "send-2"
    )
    expect(replySend?.threadId).toBe("thread-42")

    const server = serverWorkspaceWithThread("thread-42", "trg-42", "trg-99")
    const confirmed = confirmPendingSend(sync, "send-2", {
      threadId: "thread-42",
      triggerId: "trg-99"
    })
    const reconciled = reconcileWorkspace(server, confirmed.overlay)
    const thread = reconciled.workspace.threadsByChannel.general?.find(
      (candidate) => candidate.id === "thread-42"
    )

    expect(thread?.replies).toHaveLength(1)
    expect(reconciled.overlay.pendingSends).toHaveLength(0)
  })

  it("removes optimistic content when the send fails", () => {
    const queued = queuePendingSend(initialSyncState, makeThreadSend())
    const failed = failPendingSend(queued, "send-1")

    expect(failed.workspace.threadsByChannel.general ?? []).toHaveLength(0)
    expect(failed.overlay.pendingSends).toHaveLength(0)
  })

  it("subtracts recorded read baselines from polled unread counts", () => {
    const overlay = recordChannelRead(emptyOverlay, {
      id: "agents",
      unreadCount: 4,
      mentionCount: 1
    })
    const reconciled = reconcileWorkspace(initialWorkspace, overlay)
    const agents = reconciled.workspace.channels.find(
      (channel) => channel.id === "agents"
    )

    expect(agents?.unreadCount).toBe(0)
    expect(agents?.mentionCount).toBe(0)

    const busierServer: WorkspaceViewModel = {
      ...initialWorkspace,
      channels: initialWorkspace.channels.map((channel) =>
        channel.id === "agents"
          ? { ...channel, unreadCount: 7, mentionCount: 1 }
          : channel
      )
    }
    const again = reconcileWorkspace(busierServer, overlay)
    expect(
      again.workspace.channels.find((channel) => channel.id === "agents")
        ?.unreadCount
    ).toBe(3)
  })

  it("preserves local reaction toggles across polls", () => {
    const sync: WorkspaceSyncState = {
      workspace: initialWorkspace,
      overlay: emptyOverlay
    }
    const toggled = toggleReactionWithOverlay(
      sync,
      "general",
      "trg-deploy-100",
      "👍"
    )

    const reconciled = reconcileWorkspace(initialWorkspace, toggled.overlay)
    const root = reconciled.workspace.threadsByChannel.general?.find(
      (thread) => thread.id === "thread-webhook-retry-triage"
    )?.root

    expect(root?.reactions).toContainEqual({
      emoji: "👍",
      count: 1,
      active: true
    })
  })

  it("replays a local approval resolution until the server reflects it", () => {
    const sync: WorkspaceSyncState = {
      workspace: initialWorkspace,
      overlay: emptyOverlay
    }
    const resolved = resolveApprovalWithOverlay(sync, {
      channelId: "general",
      threadId: "thread-filter-policy-approval",
      itemId: "trg-mandate-19",
      resolution: "approved",
      actorName: "Ziheng Xie",
      replyId: "local-resolution-1",
      createdAtLabel: "10:05 AM"
    })

    const reconciled = reconcileWorkspace(initialWorkspace, resolved.overlay)
    const thread = reconciled.workspace.threadsByChannel.general?.find(
      (candidate) => candidate.id === "thread-filter-policy-approval"
    )

    expect(thread?.root.approval?.status).toBe("approved")
    expect(
      thread?.replies.some((reply) => reply.id === "local-resolution-1")
    ).toBe(true)
    expect(reconciled.overlay.resolutions).toHaveLength(1)
  })

  it("drops a resolution from the overlay once the server shows it resolved", () => {
    const resolvedServer: WorkspaceViewModel = {
      ...initialWorkspace,
      threadsByChannel: {
        ...initialWorkspace.threadsByChannel,
        general: (initialWorkspace.threadsByChannel.general ?? []).map(
          (thread) =>
            thread.id === "thread-filter-policy-approval"
              ? {
                  ...thread,
                  root: {
                    ...thread.root,
                    approval: thread.root.approval
                      ? { ...thread.root.approval, status: "approved" as const }
                      : undefined
                  }
                }
              : thread
        )
      }
    }

    const overlay = {
      ...emptyOverlay,
      resolutions: [
        {
          channelId: "general",
          threadId: "thread-filter-policy-approval",
          itemId: "trg-mandate-19",
          resolution: "approved" as const,
          actorName: "Ziheng Xie",
          replyId: "local-resolution-1",
          createdAtLabel: "10:05 AM"
        }
      ]
    }

    const reconciled = reconcileWorkspace(resolvedServer, overlay)
    expect(reconciled.overlay.resolutions).toHaveLength(0)
    const thread = reconciled.workspace.threadsByChannel.general?.find(
      (candidate) => candidate.id === "thread-filter-policy-approval"
    )
    expect(thread?.root.approval?.status).toBe("approved")
  })

  it("markChannelRead remains a pure workspace transform", () => {
    const next = markChannelRead(initialWorkspace, "agents")
    expect(
      next.channels.find((channel) => channel.id === "agents")?.unreadCount
    ).toBe(0)
  })
})
