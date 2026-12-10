import { Bell, Database, Hash, Lock, Pin, Search, Users } from "lucide-react"

import type { ChannelView } from "@/types/workspace"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@/components/ui/tooltip"

interface ConversationHeaderProps {
  channel: ChannelView
  searchQuery: string
  onSearchQueryChange: (query: string) => void
}

function HeaderIconButton({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function ConversationHeader({
  channel,
  searchQuery,
  onSearchQueryChange
}: ConversationHeaderProps) {
  const Icon = channel.privacy === "private" ? Lock : Hash

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b bg-background px-4">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <h1 className="whitespace-nowrap text-[17px] font-bold tracking-tight">
            {channel.name}
          </h1>
        </div>
        <Separator orientation="vertical" className="h-5" />
        <p className="hidden truncate text-sm text-muted-foreground md:block">
          {channel.topic}
        </p>
        <div className="hidden items-center gap-1 lg:flex">
          {channel.sourceLabels
            .filter(
              (source) => source !== "web-chat" && source !== "control-plane"
            )
            .slice(0, 2)
            .map((source) => (
              <Badge
                key={source}
                variant="outline"
                className="gap-1 border-border bg-muted/45 text-[10px] text-muted-foreground"
              >
                <Database className="size-2.5" />
                {source}
              </Badge>
            ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <div className="mr-1 hidden items-center rounded-lg border px-2 py-1 text-sm text-muted-foreground xl:flex">
          <Users className="mr-1.5 size-4" />
          {channel.memberCount}
        </div>
        <HeaderIconButton label="Pinned items">
          <Pin className="size-4" />
        </HeaderIconButton>
        <HeaderIconButton label="Channel notifications">
          <Bell className="size-4" />
        </HeaderIconButton>
        <div className="relative ml-2 hidden w-56 md:block">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            className="h-8 pl-8"
            placeholder={`Search #${channel.name}`}
          />
        </div>
      </div>
    </header>
  )
}
