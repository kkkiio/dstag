import { describe, expect, it } from "vitest"

import { initialWorkspace } from "../data/chat.js"
import {
  appendReply,
  appendThread,
  buildAgentStatusItems,
  countWaitingAssignments,
  createUserReply,
  createUserThread,
  filterThreads,
  markChannelRead,
  resolveApproval,
  shouldHandoffToAgent,
  toggleReaction
} from "./workspace-state.js"

describe("workspace state helpers", () => {
  it("marks only the selected channel as read", () => {
    const next = markChannelRead(initialWorkspace, "agents")
    const agents = next.channels.find((channel) => channel.id === "agents")
    const deployments = next.channels.find(
      (channel) => channel.id === "deployments"
    )

    expect(agents?.unreadCount).toBe(0)
    expect(agents?.mentionCount).toBe(0)
    expect(deployments?.unreadCount).toBe(2)
    expect(
      initialWorkspace.channels.find((channel) => channel.id === "agents")
        ?.unreadCount
    ).toBe(4)
  })

  it("appends a locally created user thread without mutating the workspace", () => {
    const thread = createUserThread({
      id: "thread-test",
      itemId: "trg-test",
      channelId: "general",
      authorId: "you",
      body: "@router investigate the failed replay",
      createdAtLabel: "10:00 AM"
    })
    const beforeCount = initialWorkspace.threadsByChannel.general?.length ?? 0
    const next = appendThread(initialWorkspace, thread)

    expect(next.threadsByChannel.general).toHaveLength(beforeCount + 1)
    expect(next.threadsByChannel.general?.at(-1)).toBe(thread)
    expect(initialWorkspace.threadsByChannel.general).toHaveLength(beforeCount)
    expect(thread.root.kind).toBe("trigger")
  })

  it("appends a reply to an existing thread and ignores missing threads", () => {
    const reply = createUserReply({
      id: "reply-test",
      channelId: "general",
      threadId: "thread-eval-92",
      authorId: "you",
      body: "Please include the replay checksum too.",
      createdAtLabel: "10:01 AM"
    })
    const next = appendReply(
      initialWorkspace,
      "general",
      "thread-eval-92",
      reply
    )
    const thread = next.threadsByChannel.general?.find(
      (candidate) => candidate.id === "thread-eval-92"
    )

    expect(thread?.replies.at(-1)).toBe(reply)
    expect(appendReply(next, "general", "missing-thread", reply)).toBe(next)
  })

  it("toggles reactions on and off", () => {
    const added = toggleReaction(
      initialWorkspace,
      "general",
      "trg-deploy-100",
      "👍"
    )
    const rootWithLike = added.threadsByChannel.general?.find(
      (thread) => thread.id === "thread-webhook-retry-triage"
    )?.root

    expect(rootWithLike?.reactions).toContainEqual({
      emoji: "👍",
      count: 1,
      active: true
    })

    const removed = toggleReaction(added, "general", "trg-deploy-100", "👍")
    const rootWithoutLike = removed.threadsByChannel.general?.find(
      (thread) => thread.id === "thread-webhook-retry-triage"
    )?.root

    expect(
      rootWithoutLike?.reactions?.some((reaction) => reaction.emoji === "👍")
    ).toBe(false)
    expect(
      toggleReaction(added, "missing-channel", "trg-deploy-100", "👍")
    ).toBe(added)
  })

  it("filters threads by reply text and domain references", () => {
    const generalThreads = initialWorkspace.threadsByChannel.general ?? []

    expect(filterThreads(generalThreads, "narrow scope")).toHaveLength(1)
    expect(filterThreads(generalThreads, "M-19")[0]?.id).toBe(
      "thread-filter-policy-approval"
    )
    expect(filterThreads(generalThreads, "")).toBe(generalThreads)
  })

  it("detects explicit agent handoff in composer text", () => {
    expect(shouldHandoffToAgent("@ds investigate this")).toBe(true)
    expect(shouldHandoffToAgent("please ask @ds to check")).toBe(true)
    expect(shouldHandoffToAgent("@DS, take a look")).toBe(true)
    expect(shouldHandoffToAgent("/assign follow up")).toBe(true)
    expect(shouldHandoffToAgent("/agent replay the batch")).toBe(true)
    expect(shouldHandoffToAgent("ordinary channel update")).toBe(false)
    expect(shouldHandoffToAgent("email me at ziheng@ds-tag.dev")).toBe(false)
  })

  it("still recognizes legacy agent handles as input", () => {
    expect(shouldHandoffToAgent("@router investigate this")).toBe(true)
    expect(shouldHandoffToAgent("please ask @devin")).toBe(true)
  })

  it("projects agent sessions and active assignments into status rows", () => {
    const items = buildAgentStatusItems(
      initialWorkspace.agentSessions,
      initialWorkspace.assignments
    )

    expect(items).toHaveLength(3)
    expect(items[0]?.label).toBe("Router running")
    expect(items[1]).toMatchObject({
      id: "asg-t184",
      tone: "waiting",
      threadId: "thread-filter-policy-approval"
    })
    expect(countWaitingAssignments(initialWorkspace.assignments)).toBe(1)
  })

  it("approving a mandate updates the approval, assignment, session, and thread", () => {
    const next = resolveApproval(initialWorkspace, {
      channelId: "general",
      threadId: "thread-filter-policy-approval",
      itemId: "trg-mandate-19",
      resolution: "approved",
      actorName: "Ziheng Xie",
      replyId: "resolution-reply-test",
      createdAtLabel: "10:05 AM"
    })
    const thread = next.threadsByChannel.general?.find(
      (candidate) => candidate.id === "thread-filter-policy-approval"
    )
    const assignment = next.assignments.find(
      (candidate) => candidate.id === "asg-t184"
    )
    const session = next.agentSessions.find(
      (candidate) => candidate.id === "session-worker-filter"
    )

    expect(thread?.root.approval?.status).toBe("approved")
    expect(thread?.root.approval?.resolutionLabel).toContain("Ziheng Xie")
    expect(thread?.replies.at(-1)?.id).toBe("resolution-reply-test")
    expect(assignment).toMatchObject({
      state: "running",
      reportState: "progress"
    })
    expect(session).toMatchObject({
      status: "running",
      currentAssignmentId: "asg-t184"
    })
    expect(countWaitingAssignments(next.assignments)).toBe(0)
  })

  it("rejecting a mandate ends the assignment and prevents repeated resolution", () => {
    const rejected = resolveApproval(initialWorkspace, {
      channelId: "general",
      threadId: "thread-filter-policy-approval",
      itemId: "trg-mandate-19",
      resolution: "rejected",
      actorName: "Ziheng Xie",
      replyId: "resolution-reply-test",
      createdAtLabel: "10:05 AM"
    })
    const assignment = rejected.assignments.find(
      (candidate) => candidate.id === "asg-t184"
    )
    const session = rejected.agentSessions.find(
      (candidate) => candidate.id === "session-worker-filter"
    )

    expect(assignment).toMatchObject({
      state: "ended",
      reportState: "dropped"
    })
    expect(session).toMatchObject({
      status: "idle",
      currentAssignmentId: undefined
    })
    expect(
      resolveApproval(rejected, {
        channelId: "general",
        threadId: "thread-filter-policy-approval",
        itemId: "trg-mandate-19",
        resolution: "approved",
        actorName: "Ziheng Xie",
        replyId: "second-resolution",
        createdAtLabel: "10:06 AM"
      })
    ).toBe(rejected)
  })
})
