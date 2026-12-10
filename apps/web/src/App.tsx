import { useMemo, useRef, useState } from "react"

import { AgentStatusStrip } from "@/components/chat/agent-status-strip"
import { ChannelSidebar } from "@/components/chat/channel-sidebar"
import { Composer } from "@/components/chat/composer"
import { ConversationHeader } from "@/components/chat/conversation-header"
import { MessageList } from "@/components/chat/message-list"
import { ThreadPanel } from "@/components/chat/thread-panel"
import { WorkspaceRail } from "@/components/chat/workspace-rail"
import { TooltipProvider } from "@/components/ui/tooltip"
import { actors, initialWorkspace } from "@/data/chat"
import {
  appendReply,
  appendThread,
  buildAgentStatusItems,
  buildRouterAcknowledgement,
  countWaitingAssignments,
  createUserReply,
  createUserThread,
  filterThreads,
  markChannelRead,
  resolveApproval,
  shouldAcknowledgeWithRouter,
  toggleReaction
} from "@/lib/workspace-state"
import type { ApprovalStatus } from "@/types/workspace"

function formatTime(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(date)
}

export function App() {
  const [workspace, setWorkspace] = useState(initialWorkspace)
  const [activeChannelId, setActiveChannelId] = useState("general")
  const [openThreadId, setOpenThreadId] = useState<string | null>(
    "thread-filter-policy-approval"
  )
  const [draftsByChannel, setDraftsByChannel] = useState<
    Record<string, string>
  >({})
  const [searchQuery, setSearchQuery] = useState("")
  const localSequence = useRef(0)

  const activeChannel =
    workspace.channels.find((channel) => channel.id === activeChannelId) ??
    workspace.channels[0]
  const activeThreads = useMemo(
    () => workspace.threadsByChannel[activeChannel.id] ?? [],
    [activeChannel.id, workspace.threadsByChannel]
  )
  const visibleThreads = useMemo(
    () => filterThreads(activeThreads, searchQuery),
    [activeThreads, searchQuery]
  )
  const openThread =
    activeThreads.find((thread) => thread.id === openThreadId) ?? null
  const statusItems = useMemo(
    () => buildAgentStatusItems(workspace.agentSessions, workspace.assignments),
    [workspace.agentSessions, workspace.assignments]
  )
  const waitingCount = countWaitingAssignments(workspace.assignments)
  const draft = draftsByChannel[activeChannel.id] ?? ""

  function nextLocalId(prefix: string) {
    localSequence.current += 1
    return `${prefix}-${localSequence.current}`
  }

  function scheduleRouterAcknowledgement(channelId: string, threadId: string) {
    window.setTimeout(() => {
      const acknowledgement = buildRouterAcknowledgement({
        id: nextLocalId("out"),
        channelId,
        threadId,
        evalId: nextLocalId("EV"),
        createdAtLabel: formatTime(new Date())
      })
      setWorkspace((current) =>
        appendReply(current, channelId, threadId, acknowledgement)
      )
    }, 450)
  }

  function selectChannel(channelId: string) {
    setActiveChannelId(channelId)
    setOpenThreadId(null)
    setSearchQuery("")
    setWorkspace((current) => markChannelRead(current, channelId))
  }

  function openAssignment(assignmentId: string) {
    const assignment = workspace.assignments.find(
      (candidate) => candidate.id === assignmentId
    )
    if (!assignment) return

    setActiveChannelId(assignment.channelId)
    setOpenThreadId(assignment.threadId)
    setSearchQuery("")
    setWorkspace((current) => markChannelRead(current, assignment.channelId))
  }

  function updateDraft(value: string) {
    setDraftsByChannel((current) => ({
      ...current,
      [activeChannel.id]: value
    }))
  }

  function sendMessage(text: string) {
    const createdAtLabel = formatTime(new Date())
    const thread = createUserThread({
      id: nextLocalId("thread"),
      itemId: nextLocalId("trg"),
      channelId: activeChannel.id,
      authorId: actors.you.id,
      body: text,
      createdAtLabel
    })

    setWorkspace((current) => appendThread(current, thread))
    setDraftsByChannel((current) => ({
      ...current,
      [activeChannel.id]: ""
    }))

    if (shouldAcknowledgeWithRouter(text)) {
      setOpenThreadId(thread.id)
      scheduleRouterAcknowledgement(activeChannel.id, thread.id)
    }
  }

  function sendReply(threadId: string, text: string) {
    const reply = createUserReply({
      id: nextLocalId("trg"),
      channelId: activeChannel.id,
      threadId,
      authorId: actors.you.id,
      body: text,
      createdAtLabel: formatTime(new Date())
    })

    setWorkspace((current) =>
      appendReply(current, activeChannel.id, threadId, reply)
    )

    if (shouldAcknowledgeWithRouter(text)) {
      scheduleRouterAcknowledgement(activeChannel.id, threadId)
    }
  }

  function toggleReactionHandler(itemId: string, emoji: string) {
    setWorkspace((current) =>
      toggleReaction(current, activeChannel.id, itemId, emoji)
    )
  }

  function resolveApprovalHandler(
    itemId: string,
    resolution: Exclude<ApprovalStatus, "pending">
  ) {
    const thread = activeThreads.find(
      (candidate) =>
        candidate.root.id === itemId ||
        candidate.replies.some((reply) => reply.id === itemId)
    )
    if (!thread) return

    const replyId = nextLocalId("out")
    const createdAtLabel = formatTime(new Date())
    setWorkspace((current) =>
      resolveApproval(current, {
        channelId: activeChannel.id,
        threadId: thread.id,
        itemId,
        resolution,
        actorName: actors.you.name,
        replyId,
        createdAtLabel
      })
    )
  }

  return (
    <TooltipProvider>
      <main className="relative flex h-screen overflow-hidden bg-background text-foreground">
        <WorkspaceRail />
        <ChannelSidebar
          channels={workspace.channels}
          agentSessions={workspace.agentSessions}
          assignments={workspace.assignments}
          activeChannelId={activeChannel.id}
          onSelectChannel={selectChannel}
          onOpenAssignment={openAssignment}
        />
        <section className="flex min-w-0 flex-1 flex-col">
          <ConversationHeader
            channel={activeChannel}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
          />
          <AgentStatusStrip
            items={statusItems}
            waitingCount={waitingCount}
            onOpenAssignment={openAssignment}
          />
          <MessageList
            channel={activeChannel}
            threads={visibleThreads}
            actorsById={actors}
            searchQuery={searchQuery}
            onOpenThread={setOpenThreadId}
            onToggleReaction={toggleReactionHandler}
            onResolveApproval={resolveApprovalHandler}
          />
          <Composer
            channelName={activeChannel.name}
            value={draft}
            onChange={updateDraft}
            onSend={sendMessage}
          />
        </section>
        {openThread ? (
          <ThreadPanel
            key={openThread.id}
            thread={openThread}
            channelName={activeChannel.name}
            actorsById={actors}
            onClose={() => setOpenThreadId(null)}
            onSendReply={sendReply}
            onResolveApproval={resolveApprovalHandler}
          />
        ) : null}
      </main>
    </TooltipProvider>
  )
}
