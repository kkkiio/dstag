import type { ReactNode } from "react"
import { Hash, Lock } from "lucide-react"

import type { ActorView, ChannelView, PresenceStatus } from "@/types/workspace"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"

interface ChannelSidebarProps {
  actor: ActorView
  channels: ChannelView[]
  activeChannelId: string
  onSelectChannel: (channelId: string) => void
  accountMenu?: ReactNode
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

export function ChannelSidebar({
  actor,
  channels,
  activeChannelId,
  onSelectChannel,
  accountMenu
}: ChannelSidebarProps) {
  return (
    <aside className="flex w-72 shrink-0 flex-col bg-[#3f0e40] text-white">
      <div className="flex h-14 items-center border-b border-white/10 px-4">
        <div className="text-[17px] font-bold tracking-tight">DS Chat</div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="pb-5">
          <div className="mt-5 px-3 text-[13px] font-medium text-white/68">
            Channels
          </div>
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
        </div>
      </ScrollArea>
      <div className="flex items-center gap-2 border-t border-white/10 p-3">
        {accountMenu ?? (
          <>
            <span className="relative">
              <Avatar size="sm">
                <AvatarFallback className="bg-emerald-600 text-[10px] font-semibold text-white">
                  {actor.initials}
                </AvatarFallback>
              </Avatar>
              <StatusDot status={actor.status} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{actor.name}</div>
              <div className="text-xs text-white/58">Online</div>
            </div>
          </>
        )}
      </div>
    </aside>
  )
}
