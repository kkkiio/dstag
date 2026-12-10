import { useState } from "react"
import type { FormEvent, KeyboardEvent } from "react"
import { AtSign, Paperclip, SendHorizontal, Smile, Zap } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@/components/ui/tooltip"

interface ComposerProps {
  channelName: string
  onSend: (text: string) => void
}

function ComposerIconButton({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className="text-muted-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function Composer({ channelName, onSend }: ComposerProps) {
  const [value, setValue] = useState("")

  function submit() {
    const text = value.trim()
    if (!text) return
    onSend(text)
    setValue("")
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="shrink-0 border-t bg-background px-4 pt-3 pb-4"
    >
      <div className="rounded-xl border bg-background shadow-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
        <Textarea
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={`Message #${channelName}`}
          className="max-h-44 min-h-20 resize-none border-0 px-3 py-2.5 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-between border-t px-2 py-1.5">
          <div className="flex items-center gap-0.5">
            <ComposerIconButton label="Add attachment">
              <Paperclip className="size-4" />
            </ComposerIconButton>
            <ComposerIconButton label="Mention someone">
              <AtSign className="size-4" />
            </ComposerIconButton>
            <ComposerIconButton label="Add emoji">
              <Smile className="size-4" />
            </ComposerIconButton>
            <ComposerIconButton label="Run agent command">
              <Zap className="size-4" />
            </ComposerIconButton>
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={!value.trim()}
            className="bg-[#007a5a] text-white hover:bg-[#006449]"
          >
            <SendHorizontal className="size-3.5" />
            Send
          </Button>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Enter to send, Shift+Enter for a new line. @router or @devin will
        eventually route work.
      </p>
    </form>
  )
}
