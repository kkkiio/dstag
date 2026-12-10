import { Bot, CircleCheck, Clock, Zap } from "lucide-react"

import { Badge } from "@/components/ui/badge"

export function AgentStatusStrip() {
  return (
    <div className="flex shrink-0 items-center gap-3 overflow-x-auto border-b bg-muted/35 px-4 py-2 text-xs text-muted-foreground">
      <div className="flex items-center gap-1.5 font-medium text-foreground">
        <Bot className="size-3.5" />
        Agent activity
      </div>
      <Badge
        variant="secondary"
        className="gap-1 bg-emerald-100 text-emerald-800 hover:bg-emerald-100"
      >
        <CircleCheck className="size-3" />
        Router healthy
      </Badge>
      <Badge
        variant="secondary"
        className="gap-1 bg-sky-100 text-sky-800 hover:bg-sky-100"
      >
        <Zap className="size-3" />
        Devin working on T-184
      </Badge>
      <Badge
        variant="secondary"
        className="gap-1 bg-amber-100 text-amber-800 hover:bg-amber-100"
      >
        <Clock className="size-3" />1 approval waiting
      </Badge>
    </div>
  )
}
