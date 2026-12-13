import { useState } from "react"
import type { FormEvent, KeyboardEvent } from "react"
import { Hash, SendHorizontal, X } from "lucide-react"

import type {
  ActorView,
  ConversationItem,
  ThreadAgentDetailView,
  ThreadView
} from "@/types/workspace"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Textarea } from "@/components/ui/textarea"
import { resolveActor } from "@/data/chat"
import { cn } from "@/lib/utils"

interface ThreadPanelProps {
  thread: ThreadView
  channelName: string
  actorsById: Record<string, ActorView>
  onClose: () => void
  onSendReply: (threadId: string, text: string) => void
}

function ThreadMessage({
  message,
  author,
  compact = false
}: {
  message: ConversationItem
  author: ActorView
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
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span
            className={cn("font-bold", compact ? "text-sm" : "text-[15px]")}
          >
            {author.name}
          </span>
          {author.kind !== "human" ? (
            <span className="rounded bg-muted px-1 text-[10px] font-semibold text-muted-foreground">
              APP
            </span>
          ) : null}
          <span className="text-xs text-muted-foreground">
            {message.createdAtLabel}
          </span>
        </div>
        <p className="mt-0.5 whitespace-pre-line text-sm leading-6 text-foreground/90">
          {message.body}
        </p>
      </div>
    </div>
  )
}

function detailDotClass(tone: ThreadAgentDetailView["tone"]) {
  switch (tone) {
    case "active":
      return "bg-sky-500"
    case "success":
      return "bg-emerald-500"
    case "warning":
      return "bg-amber-500"
    case "error":
      return "bg-red-500"
    case "neutral":
      return "bg-zinc-400"
  }
}

function AgentDetails({ details }: { details: ThreadAgentDetailView[] }) {
  if (details.length === 0) return null

  return (
    <section
      aria-label="Agent details"
      className="rounded-xl border bg-muted/30 px-3 py-2.5"
    >
      <div className="mb-2 text-xs font-semibold text-muted-foreground">
        Agent details
      </div>
      <div className="space-y-2">
        {details.map((detail) => (
          <div key={detail.id} className="flex gap-2 text-xs">
            <span
              className={cn(
                "mt-1.5 size-1.5 shrink-0 rounded-full",
                detailDotClass(detail.tone)
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium text-foreground/85">
                  {detail.label}
                </span>
                <span className="text-muted-foreground">
                  {detail.createdAtLabel}
                </span>
              </div>
              {detail.detail ? (
                <p className="mt-0.5 leading-5 text-muted-foreground">
                  {detail.detail}
                </p>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

export function ThreadPanel({
  thread,
  channelName,
  actorsById,
  onClose,
  onSendReply
}: ThreadPanelProps) {
  const [reply, setReply] = useState("")
  const rootAuthor = resolveActor(thread.root.authorId, actorsById)
  const replies = thread.replies

  function submit() {
    const text = reply.trim()
    if (!text) return
    onSendReply(thread.id, text)
    setReply("")
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <aside className="flex w-[380px] max-w-[85vw] shrink-0 flex-col border-l bg-background max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:shadow-2xl">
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
          <ThreadMessage message={thread.root} author={rootAuthor} />
          <AgentDetails details={thread.agentDetails} />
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
              author={resolveActor(threadReply.authorId, actorsById)}
              compact
            />
          ))}
        </div>
      </ScrollArea>
      <form onSubmit={handleSubmit} className="shrink-0 border-t p-3">
        <div className="rounded-xl border bg-background p-1.5 shadow-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
          <Textarea
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Reply…"
            className="min-h-10 resize-none border-0 px-2 py-1.5 text-sm shadow-none focus-visible:ring-0"
          />
          <div className="flex justify-end border-t px-1 pt-1.5">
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
        </div>
      </form>
    </aside>
  )
}
