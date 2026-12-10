import { Bot, ChevronDown, Hash, Lock, Plus } from "lucide-react"

import type {
  AgentSessionView,
  AssignmentView,
  ChannelView,
  PresenceStatus
} from "@/types/workspace"
import { actors } from "@/data/chat"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"

interface ChannelSidebarProps {
  channels: ChannelView[]
  agentSessions: AgentSessionView[]
  assignments: AssignmentView[]
  activeChannelId: string
  onSelectChannel: (channelId: string) => void
  onOpenAssignment: (assignmentId: string) => void
}

function SidebarSection({ title }: { title: string }) {
  return (
    <div className="mt-5 flex items-center justify-between px-3 text-[13px] font-medium text-white/68">
      <span>{title}</span>
      <Plus className="size-3.5" />
    </div>
  )
}

function StatusDot({ status }: { status: PresenceStatus }) {
  return (
    <span
      className={cn(
        "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-[#3f0e40]",
        status === "online" && "bg-emerald-400",
        status === "away" && "bg-amber-400",
        status === "dnd" && "bg-red-400",
        status === "offline" && "bg-zinc-400"
      )}
    />
  )
}

function sessionDotClass(status: AgentSessionView["status"]) {
  switch (status) {
    case "running":
      return "bg-emerald-300"
    case "waiting":
      return "bg-amber-300"
    case "failed":
      return "bg-red-300"
    case "idle":
    case "ended":
      return "bg-zinc-300"
  }
}

export function ChannelSidebar({
  channels,
  agentSessions,
  assignments,
  activeChannelId,
  onSelectChannel,
  onOpenAssignment
}: ChannelSidebarProps) {
  const activeSessionCount = agentSessions.filter(
    (session) => session.status === "running" || session.status === "waiting"
  ).length

  return (
    <aside className="flex w-72 shrink-0 flex-col bg-[#3f0e40] text-white">
      <div className="flex h-14 items-center justify-between border-b border-white/10 px-4">
        <button
          type="button"
          className="flex items-center gap-1 text-[17px] font-bold tracking-tight"
        >
          DS Chat
          <ChevronDown className="size-4 text-white/70" />
        </button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="pb-5">
          <SidebarSection title="Channels" />
          <nav className="mt-1 space-y-0.5 px-2" aria-label="Channels">
            {channels.map((channel) => {
              const active = channel.id === activeChannelId
              const Icon = channel.privacy === "private" ? Lock : Hash
              return (
                <button
                  key={channel.id}
                  type="button"
                  onClick={() => onSelectChannel(channel.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[15px] text-white/72 hover:bg-white/8 hover:text-white",
                    active &&
                      "bg-[#1164a3] font-semibold text-white hover:bg-[#1164a3]"
                  )}
                >
                  <Icon className="size-4 shrink-0 opacity-80" />
                  <span className="min-w-0 flex-1 truncate">
                    {channel.name}
                  </span>
                  {channel.mentionCount ? (
                    <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[11px] font-bold leading-none text-white">
                      {channel.mentionCount}
                    </span>
                  ) : channel.unreadCount ? (
                    <span className="text-xs font-semibold text-white/80">
                      {channel.unreadCount}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </nav>

          <div className="mt-5 flex items-center justify-between px-3 text-[13px] font-medium text-white/68">
            <span>Agents</span>
            <span className="rounded-full bg-emerald-400/15 px-2 py-0.5 text-[11px] text-emerald-200">
              {activeSessionCount} active
            </span>
          </div>
          <div className="mx-3 mt-2 rounded-xl bg-white/7 p-3 text-xs text-white/72">
            <div className="space-y-1.5">
              {agentSessions.map((session) => {
                const assignment = assignments.find(
                  (candidate) => candidate.id === session.currentAssignmentId
                )
                return (
                  <button
                    key={session.id}
                    type="button"
                    onClick={() => {
                      if (assignment) {
                        onOpenAssignment(assignment.id)
                      } else {
                        onSelectChannel(session.channelId)
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-white/8"
                    title={session.summary}
                  >
                    <span className="relative flex size-6 shrink-0 items-center justify-center rounded-md bg-white/10">
                      <Bot className="size-3.5 text-white/78" />
                      <span
                        className={cn(
                          "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-[#3f0e40]",
                          sessionDotClass(session.status)
                        )}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-white/88">
                        {session.displayName}
                      </span>
                      <span className="block truncate text-[11px] text-white/55">
                        {assignment
                          ? assignment.reportSummary
                          : session.summary}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </ScrollArea>
      <div className="flex items-center gap-2 border-t border-white/10 p-3">
        <span className="relative">
          <Avatar size="sm">
            <AvatarFallback className="bg-emerald-600 text-[10px] font-semibold text-white">
              {actors.you.initials}
            </AvatarFallback>
          </Avatar>
          <StatusDot status={actors.you.status} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{actors.you.name}</div>
          <div className="text-xs text-white/58">Online</div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-white/70 hover:bg-white/10 hover:text-white"
          aria-label="New message"
        >
          <Plus className="size-4" />
        </Button>
      </div>
    </aside>
  )
}
