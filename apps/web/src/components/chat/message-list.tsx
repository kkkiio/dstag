import { useEffect, useRef } from "react"
import { Hash, Lock, SearchX } from "lucide-react"

import type {
  ActorView,
  ApprovalStatus,
  ChannelView,
  ThreadView
} from "@/types/workspace"
import { Separator } from "@/components/ui/separator"
import { ScrollArea } from "@/components/ui/scroll-area"
import { resolveActor } from "@/data/chat"
import { MessageItem } from "./message-item"

interface MessageListProps {
  channel: ChannelView
  threads: ThreadView[]
  actorsById: Record<string, ActorView>
  searchQuery: string
  onOpenThread: (threadId: string) => void
  onToggleReaction: (itemId: string, emoji: string) => void
  onResolveApproval: (
    itemId: string,
    resolution: Exclude<ApprovalStatus, "pending">
  ) => void
}

export function MessageList({
  channel,
  threads,
  actorsById,
  searchQuery,
  onOpenThread,
  onToggleReaction,
  onResolveApproval
}: MessageListProps) {
  const endRef = useRef<HTMLDivElement>(null)
  const Icon = channel.privacy === "private" ? Lock : Hash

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
  }, [threads.length, channel.id])

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-4 py-4">
        <div className="mb-5 rounded-xl border bg-muted/30 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-background shadow-sm">
              <Icon className="size-4 text-muted-foreground" />
            </span>
            <div>
              <h2 className="font-bold tracking-tight">
                This is the beginning of #{channel.name}
              </h2>
              <p className="text-sm text-muted-foreground">{channel.topic}</p>
            </div>
          </div>
        </div>
        <div className="mb-4 flex items-center gap-3">
          <Separator className="flex-1" />
          <span className="rounded-full border bg-background px-3 py-1 text-xs font-semibold text-muted-foreground shadow-sm">
            Today
          </span>
          <Separator className="flex-1" />
        </div>
        {threads.length ? (
          <div className="space-y-1">
            {threads.map((thread) => {
              const author = resolveActor(thread.root.authorId, actorsById)
              return (
                <MessageItem
                  key={thread.id}
                  thread={thread}
                  author={author}
                  actorsById={actorsById}
                  onOpenThread={onOpenThread}
                  onToggleReaction={onToggleReaction}
                  onResolveApproval={onResolveApproval}
                />
              )
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center rounded-xl border border-dashed bg-muted/25 px-4 py-10 text-center">
            <SearchX className="mb-2 size-6 text-muted-foreground" />
            <div className="font-semibold">
              No threads match “{searchQuery}”
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              Try a different search term.
            </p>
          </div>
        )}
        <div ref={endRef} />
      </div>
    </ScrollArea>
  )
}
