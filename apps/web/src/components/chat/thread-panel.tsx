import { useState } from "react"
import type { FormEvent } from "react"
import { Hash, SendHorizontal, X } from "lucide-react"

import type { ChatMessage, User } from "@/data/chat"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { cn } from "@/lib/utils"

interface ThreadPanelProps {
  message: ChatMessage
  channelName: string
  usersById: Record<string, User>
  onClose: () => void
}

function ThreadMessage({
  message,
  author,
  compact = false
}: {
  message: ChatMessage
  author: User
  compact?: boolean
}) {
  return (
    <div className="flex gap-3">
      <Avatar size={compact ? "sm" : "default"} className="mt-0.5">
        <AvatarFallback
          className={cn(
            author.color,
            "font-semibold text-white",
            compact ? "text-[10px]" : "text-xs"
          )}
        >
          {author.initials}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span
            className={cn("font-bold", compact ? "text-sm" : "text-[15px]")}
          >
            {author.name}
          </span>
          {author.bot ? (
            <span className="rounded bg-muted px-1 text-[10px] font-semibold text-muted-foreground">
              APP
            </span>
          ) : null}
          <span className="text-xs text-muted-foreground">
            {message.timestamp}
          </span>
        </div>
        <p className="mt-0.5 whitespace-pre-line text-sm leading-6 text-foreground/90">
          {message.text}
        </p>
      </div>
    </div>
  )
}

export function ThreadPanel({
  message,
  channelName,
  usersById,
  onClose
}: ThreadPanelProps) {
  const [reply, setReply] = useState("")
  const rootAuthor = usersById[message.authorId] ?? usersById.you
  const replies = message.replies ?? []

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setReply("")
  }

  return (
    <aside className="hidden w-[380px] shrink-0 flex-col border-l bg-background xl:flex">
      <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
        <div>
          <h2 className="text-[17px] font-bold">Thread</h2>
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <Hash className="size-3" />
            {channelName}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label="Close thread"
        >
          <X className="size-4" />
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 px-4 py-4">
          <ThreadMessage message={message} author={rootAuthor} />
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-muted-foreground">
              {replies.length} {replies.length === 1 ? "reply" : "replies"}
            </span>
            <Separator className="flex-1" />
          </div>
          {replies.map((threadReply) => (
            <ThreadMessage
              key={threadReply.id}
              message={threadReply}
              author={usersById[threadReply.authorId] ?? usersById.you}
              compact
            />
          ))}
        </div>
      </ScrollArea>
      <form onSubmit={handleSubmit} className="shrink-0 border-t p-3">
        <div className="flex items-center gap-2 rounded-xl border bg-background p-1.5 shadow-sm">
          <Input
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            placeholder="Reply…"
            className="border-0 shadow-none focus-visible:ring-0"
          />
          <Button
            type="submit"
            size="icon-sm"
            disabled={!reply.trim()}
            aria-label="Send reply"
            className="bg-[#007a5a] text-white hover:bg-[#006449]"
          >
            <SendHorizontal className="size-3.5" />
          </Button>
        </div>
      </form>
    </aside>
  )
}
