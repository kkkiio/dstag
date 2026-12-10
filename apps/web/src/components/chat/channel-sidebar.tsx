import { ChevronDown, Hash, Lock, Plus } from "lucide-react"

import type { Channel, User } from "@/data/chat"
import { directMessages, users } from "@/data/chat"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"

interface ChannelSidebarProps {
  channels: Channel[]
  activeChannelId: string
  onSelectChannel: (channelId: string) => void
}

function SidebarSection({ title }: { title: string }) {
  return (
    <div className="mt-5 flex items-center justify-between px-3 text-[13px] font-medium text-white/68">
      <span>{title}</span>
      <Plus className="size-3.5" />
    </div>
  )
}

function StatusDot({ status }: { status: User["status"] }) {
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
  channels,
  activeChannelId,
  onSelectChannel
}: ChannelSidebarProps) {
  return (
    <aside className="flex w-72 shrink-0 flex-col bg-[#3f0e40] text-white">
      <div className="flex h-14 items-center justify-between border-b border-white/10 px-4">
        <button
          type="button"
          className="flex items-center gap-1 text-[17px] font-bold tracking-tight"
        >
          Ds Tag
          <ChevronDown className="size-4 text-white/70" />
        </button>
        <Badge className="border-white/15 bg-white/10 text-white hover:bg-white/10">
          MVP
        </Badge>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="pb-5">
          <SidebarSection title="Channels" />
          <nav className="mt-1 space-y-0.5 px-2" aria-label="Channels">
            {channels.map((channel) => {
              const active = channel.id === activeChannelId
              const Icon = channel.private ? Lock : Hash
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
                  {channel.mentions ? (
                    <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[11px] font-bold leading-none text-white">
                      {channel.mentions}
                    </span>
                  ) : channel.unread ? (
                    <span className="text-xs font-semibold text-white/80">
                      {channel.unread}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </nav>

          <SidebarSection title="Direct messages" />
          <nav className="mt-1 space-y-0.5 px-2" aria-label="Direct messages">
            {directMessages.map((user) => (
              <button
                key={user.id}
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[15px] text-white/72 hover:bg-white/8 hover:text-white"
              >
                <span className="relative">
                  <Avatar size="sm">
                    <AvatarFallback
                      className={cn(
                        user.color,
                        "text-[10px] font-semibold text-white"
                      )}
                    >
                      {user.initials}
                    </AvatarFallback>
                  </Avatar>
                  <StatusDot status={user.status} />
                </span>
                <span className="min-w-0 flex-1 truncate">{user.name}</span>
                {user.bot ? (
                  <Badge className="border-white/15 bg-white/10 px-1.5 text-[10px] text-white/80 hover:bg-white/10">
                    APP
                  </Badge>
                ) : null}
              </button>
            ))}
          </nav>

          <SidebarSection title="Agents" />
          <div className="mx-3 mt-2 rounded-xl bg-white/7 p-3 text-xs text-white/72">
            <div className="mb-2 flex items-center justify-between text-white">
              <span className="font-semibold">Active workers</span>
              <span className="rounded-full bg-emerald-400/15 px-2 py-0.5 text-emerald-200">
                2 online
              </span>
            </div>
            <div className="space-y-2">
              {[users.devin, users.router].map((agent) => (
                <div key={agent.id} className="flex items-center gap-2">
                  <span className="size-1.5 rounded-full bg-emerald-300" />
                  <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                  <span>{agent.id === "devin" ? "working" : "routing"}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </ScrollArea>
      <div className="flex items-center gap-2 border-t border-white/10 p-3">
        <span className="relative">
          <Avatar size="sm">
            <AvatarFallback className="bg-emerald-600 text-[10px] font-semibold text-white">
              ZX
            </AvatarFallback>
          </Avatar>
          <StatusDot status="online" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">Ziheng Xie</div>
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
