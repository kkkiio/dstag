import { Bot, CircleCheck, Clock, Zap } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import type { AgentStatusItem } from "@/lib/workspace-state"
import { cn } from "@/lib/utils"

interface AgentStatusStripProps {
  items: AgentStatusItem[]
  waitingCount: number
  onOpenAssignment: (assignmentId: string) => void
}

function toneClass(tone: AgentStatusItem["tone"]) {
  switch (tone) {
    case "healthy":
      return "bg-emerald-100 text-emerald-800 hover:bg-emerald-100"
    case "active":
      return "bg-sky-100 text-sky-800 hover:bg-sky-100"
    case "waiting":
      return "bg-amber-100 text-amber-800 hover:bg-amber-100"
    case "attention":
      return "bg-red-100 text-red-800 hover:bg-red-100"
    case "idle":
      return "bg-zinc-100 text-zinc-700 hover:bg-zinc-100"
  }
}

function toneIcon(tone: AgentStatusItem["tone"]) {
  switch (tone) {
    case "healthy":
      return <CircleCheck className="size-3" />
    case "active":
      return <Zap className="size-3" />
    case "waiting":
    case "attention":
    case "idle":
      return <Clock className="size-3" />
  }
}

export function AgentStatusStrip({
  items,
  waitingCount,
  onOpenAssignment
}: AgentStatusStripProps) {
  return (
    <div className="flex shrink-0 items-center gap-3 overflow-x-auto border-b bg-muted/35 px-4 py-2 text-xs text-muted-foreground">
      <div className="flex items-center gap-1.5 font-medium whitespace-nowrap text-foreground">
        <Bot className="size-3.5" />
        Agent activity
      </div>
      {items.map((item) => {
        const assignmentId = item.assignmentId
        const badge = (
          <Badge
            variant="secondary"
            className={cn(
              "max-w-72 gap-1 whitespace-nowrap",
              toneClass(item.tone)
            )}
            title={item.detail}
          >
            {toneIcon(item.tone)}
            <span className="font-semibold">{item.label}</span>
            <span className="max-w-36 truncate font-normal">{item.detail}</span>
          </Badge>
        )

        if (!assignmentId) {
          return <span key={item.id}>{badge}</span>
        }

        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpenAssignment(assignmentId)}
            className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Open ${item.label}`}
          >
            {badge}
          </button>
        )
      })}
      <Badge
        variant="secondary"
        className={cn(
          "gap-1 whitespace-nowrap",
          waitingCount > 0
            ? "bg-amber-100 text-amber-800 hover:bg-amber-100"
            : "bg-emerald-100 text-emerald-800 hover:bg-emerald-100"
        )}
      >
        <Clock className="size-3" />
        {waitingCount > 0
          ? `${waitingCount} approval${waitingCount === 1 ? "" : "s"} waiting`
          : "No approvals waiting"}
      </Badge>
    </div>
  )
}
