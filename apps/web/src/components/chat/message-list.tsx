import { useEffect, useRef } from "react"

import type { ChatMessage, User } from "@/data/chat"
import { Separator } from "@/components/ui/separator"
import { ScrollArea } from "@/components/ui/scroll-area"
import { MessageItem } from "./message-item"

interface MessageListProps {
  messages: ChatMessage[]
  usersById: Record<string, User>
  onOpenThread: (messageId: string) => void
  onToggleReaction: (messageId: string, emoji: string) => void
}

export function MessageList({
  messages,
  usersById,
  onOpenThread,
  onToggleReaction
}: MessageListProps) {
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      const viewport = endRef.current?.closest<HTMLElement>(
        '[data-slot="scroll-area-viewport"]'
      )
      if (viewport) {
        viewport.scrollTop = viewport.scrollHeight
      }
    }, 0)

    return () => window.clearTimeout(timeout)
  }, [messages.length])

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-4 py-4">
        <div className="mb-4 flex items-center gap-3">
          <Separator className="flex-1" />
          <span className="rounded-full border bg-background px-3 py-1 text-xs font-semibold text-muted-foreground shadow-sm">
            Today
          </span>
          <Separator className="flex-1" />
        </div>
        <div className="space-y-1">
          {messages.map((message) => {
            const author = usersById[message.authorId] ?? usersById.you
            return (
              <MessageItem
                key={message.id}
                message={message}
                author={author}
                usersById={usersById}
                onOpenThread={onOpenThread}
                onToggleReaction={onToggleReaction}
              />
            )
          })}
        </div>
        <div className="mt-5 rounded-xl border border-dashed bg-muted/35 px-4 py-3 text-sm text-muted-foreground">
          End of recent history. Older messages, search, and virtualized loading
          would be wired to the control plane later.
        </div>
        <div ref={endRef} />
      </div>
    </ScrollArea>
  )
}
