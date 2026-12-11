import { Reply, Smile } from "lucide-react"

import type { ActorView, ReactionView, ThreadView } from "@/types/workspace"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { resolveActor } from "@/data/chat"
import { cn } from "@/lib/utils"

interface MessageItemProps {
  thread: ThreadView
  author: ActorView
  actorsById: Record<string, ActorView>
  onOpenThread: (threadId: string) => void
  onToggleReaction: (itemId: string, emoji: string) => void
}

function MessageActionButton({
  label,
  children,
  onClick
}: {
  label: string
  children: React.ReactNode
  onClick?: () => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-xs"
      aria-label={label}
      onClick={onClick}
      className="bg-background"
    >
      {children}
    </Button>
  )
}

function ReactionPill({
  reaction,
  onClick
}: {
  reaction: ReactionView
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full border px-2 py-0.5 text-xs transition-colors hover:border-sky-300 hover:bg-sky-50",
        reaction.active
          ? "border-sky-300 bg-sky-50 text-sky-800"
          : "border-border bg-background"
      )}
    >
      <span className="mr-1">{reaction.emoji}</span>
      <span className="font-semibold">{reaction.count}</span>
    </button>
  )
}

export function MessageItem({
  thread,
  author,
  actorsById,
  onOpenThread,
  onToggleReaction
}: MessageItemProps) {
  const message = thread.root
  const replyCount = thread.replies.length
  const replyAuthors = Array.from(
    new Set(thread.replies.map((reply) => reply.authorId))
  ).slice(0, 3)

  return (
    <article className="group relative rounded-lg px-2 py-2.5 hover:bg-muted/55">
      <div className="pointer-events-none absolute -top-3 right-4 z-10 flex items-center gap-1 rounded-lg border bg-background p-1 opacity-0 shadow-sm transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
        <MessageActionButton
          label="React with thumbs up"
          onClick={() => onToggleReaction(message.id, "👍")}
        >
          <Smile className="size-3.5" />
        </MessageActionButton>
        <MessageActionButton
          label="Reply in thread"
          onClick={() => onOpenThread(thread.id)}
        >
          <Reply className="size-3.5" />
        </MessageActionButton>
      </div>

      <div className="flex gap-3">
        <Avatar className="mt-0.5 size-9">
          <AvatarFallback
            className={cn(author.color, "text-xs font-semibold text-white")}
          >
            {author.initials}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-[15px] font-bold text-foreground">
              {author.name}
            </span>
            {author.kind !== "human" ? (
              <Badge className="h-4 px-1 text-[10px] font-semibold">APP</Badge>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {message.createdAtLabel}
            </span>
          </div>
          <p className="mt-0.5 max-w-4xl whitespace-pre-line text-[15px] leading-6 text-foreground/92">
            {message.body}
          </p>
          {message.reactions?.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {message.reactions.map((reaction) => (
                <ReactionPill
                  key={reaction.emoji}
                  reaction={reaction}
                  onClick={() => onToggleReaction(message.id, reaction.emoji)}
                />
              ))}
            </div>
          ) : null}
          {replyCount ? (
            <button
              type="button"
              onClick={() => onOpenThread(thread.id)}
              className="mt-2 flex items-center gap-2 rounded-md px-1 py-1 text-sm font-semibold text-sky-700 hover:bg-sky-50"
            >
              <span className="flex -space-x-1.5">
                {replyAuthors.map((authorId) => {
                  const replyAuthor = resolveActor(authorId, actorsById)
                  return (
                    <Avatar
                      key={authorId}
                      size="sm"
                      className="ring-2 ring-background"
                    >
                      <AvatarFallback
                        className={cn(
                          replyAuthor.color,
                          "text-[9px] font-semibold text-white"
                        )}
                      >
                        {replyAuthor.initials}
                      </AvatarFallback>
                    </Avatar>
                  )
                })}
              </span>
              {replyCount} {replyCount === 1 ? "reply" : "replies"}
            </button>
          ) : null}
        </div>
      </div>
    </article>
  )
}
