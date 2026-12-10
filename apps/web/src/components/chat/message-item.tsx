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

import type {
  ActorView,
  ApprovalStatus,
  ConversationItem,
  ReactionView,
  ThreadView
} from "@/types/workspace"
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
import { resolveActor } from "@/data/chat"
import { cn } from "@/lib/utils"

interface MessageItemProps {
  thread: ThreadView
  author: ActorView
  actorsById: Record<string, ActorView>
  onOpenThread: (threadId: string) => void
  onToggleReaction: (itemId: string, emoji: string) => void
  onResolveApproval: (
    itemId: string,
    resolution: Exclude<ApprovalStatus, "pending">
  ) => void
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

function MessageContext({ message }: { message: ConversationItem }) {
  const source =
    message.sourceLabel &&
    message.sourceLabel !== "web-chat" &&
    message.sourceLabel !== "control-plane"
      ? message.sourceLabel
      : null
  const ticketId = message.domainRefs?.ticketId
  if (!source && !ticketId) return null

  const detailRefs = Object.entries(message.domainRefs ?? {})
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n")

  return (
    <div
      className="mt-1 flex items-center gap-2 text-xs text-muted-foreground"
      title={detailRefs || undefined}
    >
      {source ? <span>via {source}</span> : null}
      {ticketId ? (
        <Badge
          variant="outline"
          className="h-4 border-border/80 bg-muted/35 px-1.5 text-[10px] font-medium text-muted-foreground"
        >
          {ticketId}
        </Badge>
      ) : null}
    </div>
  )
}

export function ApprovalCard({
  message,
  onResolveApproval
}: {
  message: ConversationItem
  onResolveApproval: MessageItemProps["onResolveApproval"]
}) {
  if (!message.approval) return null

  const approval = message.approval
  const pending = approval.status === "pending"
  const approved = approval.status === "approved"

  return (
    <Card
      className={cn(
        "mt-3 max-w-2xl gap-0 py-0 shadow-none",
        pending && "border-amber-200 bg-amber-50/70",
        approved && "border-emerald-200 bg-emerald-50/70",
        approval.status === "rejected" && "border-red-200 bg-red-50/60"
      )}
    >
      <CardHeader
        className={cn(
          "border-b px-4 py-3",
          pending && "border-amber-200/70",
          approved && "border-emerald-200/70",
          approval.status === "rejected" && "border-red-200/70"
        )}
      >
        <div>
          <div className="mb-1 flex items-center gap-2">
            <Badge
              className={cn(
                pending && "bg-amber-200 text-amber-900 hover:bg-amber-200",
                approved &&
                  "bg-emerald-200 text-emerald-900 hover:bg-emerald-200",
                approval.status === "rejected" &&
                  "bg-red-200 text-red-900 hover:bg-red-200"
              )}
            >
              {pending
                ? "Approval required"
                : approved
                  ? "Approved"
                  : "Rejected"}
            </Badge>
            <Badge
              variant="outline"
              className="border-amber-300 bg-transparent text-amber-900"
            >
              {approval.risk} risk
            </Badge>
          </div>
          <CardTitle className="text-sm">{approval.title}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="px-4 py-3 text-sm">
        <p className="mb-3 text-foreground/85">{approval.summary}</p>
        <ul className="space-y-1 text-muted-foreground">
          {approval.actions.map((action) => (
            <li key={action} className="flex items-center gap-2">
              <CircleCheck className="size-3.5 text-amber-700" />
              {action}
            </li>
          ))}
        </ul>
        <div className="mt-3 rounded-lg border border-border/70 bg-background/70 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground/80">Scope:</span>{" "}
          {approval.mandateScope}
        </div>
      </CardContent>
      <CardFooter className="justify-between border-inherit bg-transparent px-4 py-3">
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="size-3.5" />
          {pending
            ? `Expires in ${approval.expiresIn}`
            : (approval.resolutionLabel ?? approval.status)}
        </span>
        {pending ? (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onResolveApproval(message.id, "rejected")}
              className="border-red-200 text-red-700 hover:bg-red-50"
            >
              <X className="size-3.5" />
              Reject
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => onResolveApproval(message.id, "approved")}
              className="bg-emerald-700 text-white hover:bg-emerald-800"
            >
              <CircleCheck className="size-3.5" />
              Approve
            </Button>
          </div>
        ) : null}
      </CardFooter>
    </Card>
  )
}

export function MessageItem({
  thread,
  author,
  actorsById,
  onOpenThread,
  onToggleReaction,
  onResolveApproval
}: MessageItemProps) {
  const message = thread.root
  const replyCount = thread.replies.length
  const replyAuthors = Array.from(
    new Set(thread.replies.map((reply) => reply.authorId))
  ).slice(0, 3)

  return (
    <article className="group relative rounded-lg px-2 py-2.5 hover:bg-muted/55">
      <div className="absolute -top-3 right-4 z-10 hidden items-center gap-1 rounded-lg border bg-background p-1 shadow-sm group-hover:flex">
        <MessageActionButton
          label="Add reaction"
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
          <MessageContext message={message} />
          <ApprovalCard
            message={message}
            onResolveApproval={onResolveApproval}
          />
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
