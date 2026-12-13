import { Hash, Lock, Search, Settings } from "lucide-react"

import type { ChannelView } from "@/types/workspace"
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
  onOpenSettings: () => void
}

export function ConversationHeader({
  channel,
  searchQuery,
  onSearchQueryChange,
  onOpenSettings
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
        {channel.topic ? (
          <>
            <Separator orientation="vertical" className="h-5" />
            <p className="hidden truncate text-sm text-muted-foreground md:block">
              {channel.topic}
            </p>
          </>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <div className="relative mr-1 hidden w-56 md:block">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            className="h-8 pl-8"
            placeholder={`Search #${channel.name}`}
          />
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Open #${channel.name} settings`}
              onClick={onOpenSettings}
            >
              <Settings className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Channel settings</TooltipContent>
        </Tooltip>
      </div>
    </header>
  )
}
