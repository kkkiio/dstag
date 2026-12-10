import {
  Bookmark,
  CircleCheck,
  Clock,
  MoreHorizontal,
  Reply,
  Share,
  Smile,
  X
} from "lucide-react"

import type { ChatMessage, Reaction, User } from "@/data/chat"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle
} from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

interface MessageItemProps {
  message: ChatMessage
  author: User
  usersById: Record<string, User>
  onOpenThread: (messageId: string) => void
  onToggleReaction: (messageId: string, emoji: string) => void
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
  reaction: Reaction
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

function ApprovalCard({ message }: { message: ChatMessage }) {
  if (!message.approval) return null

  return (
    <Card className="mt-3 max-w-2xl gap-0 border-amber-200 bg-amber-50/70 py-0 shadow-none">
      <CardHeader className="border-b border-amber-200/70 px-4 py-3">
        <div>
          <div className="mb-1 flex items-center gap-2">
            <Badge className="bg-amber-200 text-amber-900 hover:bg-amber-200">
              Approval required
            </Badge>
            <Badge
              variant="outline"
              className="border-amber-300 bg-transparent text-amber-900"
            >
              {message.approval.risk} risk
            </Badge>
          </div>
          <CardTitle className="text-sm">{message.approval.title}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="px-4 py-3 text-sm">
        <p className="mb-3 text-foreground/85">{message.approval.summary}</p>
        <ul className="space-y-1 text-muted-foreground">
          {message.approval.actions.map((action) => (
            <li key={action} className="flex items-center gap-2">
              <CircleCheck className="size-3.5 text-amber-700" />
              {action}
            </li>
          ))}
        </ul>
      </CardContent>
      <CardFooter className="justify-between border-amber-200/70 bg-transparent px-4 py-3">
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="size-3.5" />
          Expires in {message.approval.expiresIn}
        </span>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="border-red-200 text-red-700 hover:bg-red-50"
          >
            <X className="size-3.5" />
            Reject
          </Button>
          <Button
            type="button"
            size="sm"
            className="bg-emerald-700 text-white hover:bg-emerald-800"
          >
            <CircleCheck className="size-3.5" />
            Approve
          </Button>
        </div>
      </CardFooter>
    </Card>
  )
}

export function MessageItem({
  message,
  author,
  usersById,
  onOpenThread,
  onToggleReaction
}: MessageItemProps) {
  const replyCount = message.replies?.length ?? 0
  const replyAuthors = Array.from(
    new Set((message.replies ?? []).map((reply) => reply.authorId))
  ).slice(0, 3)

  return (
    <article className="group relative rounded-lg px-2 py-2.5 hover:bg-muted/55">
      <div className="absolute -top-3 right-4 z-10 hidden items-center gap-1 rounded-lg border bg-background p-1 shadow-sm group-hover:flex">
        <MessageActionButton label="Add reaction">
          <Smile className="size-3.5" />
        </MessageActionButton>
        <MessageActionButton
          label="Reply in thread"
          onClick={() => onOpenThread(message.id)}
        >
          <Reply className="size-3.5" />
        </MessageActionButton>
        <MessageActionButton label="Share message">
          <Share className="size-3.5" />
        </MessageActionButton>
        <MessageActionButton label="Save message">
          <Bookmark className="size-3.5" />
        </MessageActionButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label="More actions"
              className="bg-background"
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem>Edit message</DropdownMenuItem>
            <DropdownMenuItem>Copy link</DropdownMenuItem>
            <DropdownMenuItem>Pin to channel</DropdownMenuItem>
            <DropdownMenuItem className="text-destructive">
              Delete message
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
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
            {author.bot ? (
              <Badge className="h-4 px-1 text-[10px] font-semibold">APP</Badge>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {message.timestamp}
            </span>
            {message.edited ? (
              <span className="text-xs text-muted-foreground">(edited)</span>
            ) : null}
          </div>
          <p className="mt-0.5 max-w-4xl whitespace-pre-line text-[15px] leading-6 text-foreground/92">
            {message.text}
          </p>
          <ApprovalCard message={message} />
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
              onClick={() => onOpenThread(message.id)}
              className="mt-2 flex items-center gap-2 rounded-md px-1 py-1 text-sm font-semibold text-sky-700 hover:bg-sky-50"
            >
              <span className="flex -space-x-1.5">
                {replyAuthors.map((authorId) => {
                  const replyAuthor = usersById[authorId]
                  return (
                    <Avatar
                      key={authorId}
                      size="sm"
                      className="ring-2 ring-background"
                    >
                      <AvatarFallback
                        className={cn(
                          replyAuthor?.color ?? "bg-zinc-500",
                          "text-[9px] font-semibold text-white"
                        )}
                      >
                        {replyAuthor?.initials ?? "?"}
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
