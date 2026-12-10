import { useMemo, useState } from "react"

import { AgentStatusStrip } from "@/components/chat/agent-status-strip"
import { ChannelSidebar } from "@/components/chat/channel-sidebar"
import { Composer } from "@/components/chat/composer"
import { ConversationHeader } from "@/components/chat/conversation-header"
import { MessageList } from "@/components/chat/message-list"
import { ThreadPanel } from "@/components/chat/thread-panel"
import { WorkspaceRail } from "@/components/chat/workspace-rail"
import { TooltipProvider } from "@/components/ui/tooltip"
import { channels, initialMessages, users } from "@/data/chat"
import type { ChatMessage } from "@/data/chat"

function formatTime(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(date)
}

export function App() {
  const [activeChannelId, setActiveChannelId] = useState("general")
  const [messagesByChannel, setMessagesByChannel] = useState(initialMessages)
  const [openThreadId, setOpenThreadId] = useState<string | null>("m-103")

  const activeChannel =
    channels.find((channel) => channel.id === activeChannelId) ?? channels[0]
  const activeMessages = useMemo(
    () => messagesByChannel[activeChannel.id] ?? [],
    [activeChannel.id, messagesByChannel]
  )
  const openThread =
    activeMessages.find((message) => message.id === openThreadId) ?? null

  function selectChannel(channelId: string) {
    setActiveChannelId(channelId)
    setOpenThreadId(null)
  }

  function sendMessage(text: string) {
    const message: ChatMessage = {
      id: `local-${Date.now()}`,
      channelId: activeChannel.id,
      authorId: "you",
      timestamp: formatTime(new Date()),
      text
    }

    setMessagesByChannel((current) => ({
      ...current,
      [activeChannel.id]: [...(current[activeChannel.id] ?? []), message]
    }))
  }

  function toggleReaction(messageId: string, emoji: string) {
    setMessagesByChannel((current) => ({
      ...current,
      [activeChannel.id]: (current[activeChannel.id] ?? []).map((message) => {
        if (message.id !== messageId) return message

        const reactions = message.reactions ?? []
        const existing = reactions.find((reaction) => reaction.emoji === emoji)
        if (!existing) {
          return {
            ...message,
            reactions: [...reactions, { emoji, count: 1, active: true }]
          }
        }

        const nextCount = existing.active
          ? existing.count - 1
          : existing.count + 1
        const nextReactions = reactions
          .map((reaction) =>
            reaction.emoji === emoji
              ? { ...reaction, count: nextCount, active: !reaction.active }
              : reaction
          )
          .filter((reaction) => reaction.count > 0)

        return { ...message, reactions: nextReactions }
      })
    }))
  }

  return (
    <TooltipProvider>
      <main className="flex h-screen overflow-hidden bg-background text-foreground">
        <WorkspaceRail />
        <ChannelSidebar
          channels={channels}
          activeChannelId={activeChannel.id}
          onSelectChannel={selectChannel}
        />
        <section className="flex min-w-0 flex-1 flex-col">
          <ConversationHeader channel={activeChannel} />
          <AgentStatusStrip />
          <MessageList
            messages={activeMessages}
            usersById={users}
            onOpenThread={setOpenThreadId}
            onToggleReaction={toggleReaction}
          />
          <Composer channelName={activeChannel.name} onSend={sendMessage} />
        </section>
        {openThread ? (
          <ThreadPanel
            message={openThread}
            channelName={activeChannel.name}
            usersById={users}
            onClose={() => setOpenThreadId(null)}
          />
        ) : null}
      </main>
    </TooltipProvider>
  )
}
