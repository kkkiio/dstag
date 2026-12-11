import type { ReactNode } from "react"
import { Bell, ListTodo, MessageSquare, MoreHorizontal } from "lucide-react"

import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import type { ActorView } from "@/types/workspace"

const railItems = [
  { label: "Messages", icon: MessageSquare, active: true },
  { label: "Activity", icon: Bell, active: false },
  { label: "Tasks", icon: ListTodo, active: false }
]

interface WorkspaceRailProps {
  actor: ActorView
  accountMenu?: ReactNode
}

export function WorkspaceRail({ actor, accountMenu }: WorkspaceRailProps) {
  return (
    <aside className="flex w-[68px] shrink-0 flex-col items-center border-r border-black/20 bg-[#350d36] py-3 text-white">
      <div className="mb-4 flex size-10 items-center justify-center rounded-xl bg-white/12 text-sm font-bold shadow-inner">
        DS
      </div>
      <nav
        className="flex flex-1 flex-col items-center gap-2"
        aria-label="Workspace sections"
      >
        {railItems.map((item) => {
          const Icon = item.icon
          return (
            <Tooltip key={item.label}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  className={cn(
                    "rounded-xl text-white/68 hover:bg-white/10 hover:text-white",
                    item.active && "bg-white/14 text-white"
                  )}
                  aria-label={item.label}
                >
                  <Icon className="size-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{item.label}</TooltipContent>
            </Tooltip>
          )
        })}
      </nav>
      <div className="flex flex-col items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          className="rounded-xl text-white/60 hover:bg-white/10 hover:text-white"
          aria-label="More"
        >
          <MoreHorizontal className="size-5" />
        </Button>
        {accountMenu ?? (
          <Avatar className="size-9">
            <AvatarFallback className="bg-emerald-600 text-xs font-semibold text-white">
              {actor.initials}
            </AvatarFallback>
          </Avatar>
        )}
      </div>
    </aside>
  )
}
