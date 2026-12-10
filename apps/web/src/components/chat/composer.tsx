import { useRef } from "react"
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
  value: string
  onChange: (value: string) => void
  onSend: (text: string) => void
}

function ComposerIconButton({
  label,
  children,
  onClick,
  disabled = false
}: {
  label: string
  children: React.ReactNode
  onClick?: () => void
  disabled?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={onClick}
          disabled={disabled}
          className="text-muted-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function Composer({
  channelName,
  value,
  onChange,
  onSend
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  function insertSnippet(snippet: string) {
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? value.length
    const end = textarea?.selectionEnd ?? value.length
    const nextValue = `${value.slice(0, start)}${snippet}${value.slice(end)}`
    onChange(nextValue)

    window.setTimeout(() => {
      const cursor = start + snippet.length
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(cursor, cursor)
    }, 0)
  }

  function submit() {
    const text = value.trim()
    if (!text) return
    onSend(text)
    textareaRef.current?.focus()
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
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={`Message #${channelName}`}
          className="max-h-44 min-h-20 resize-none border-0 px-3 py-2.5 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-between border-t px-2 py-1.5">
          <div className="flex items-center gap-0.5">
            <ComposerIconButton label="Add attachment" disabled>
              <Paperclip className="size-4" />
            </ComposerIconButton>
            <ComposerIconButton
              label="Mention someone"
              onClick={() => insertSnippet("@")}
            >
              <AtSign className="size-4" />
            </ComposerIconButton>
            <ComposerIconButton
              label="Add emoji"
              onClick={() => insertSnippet("✅")}
            >
              <Smile className="size-4" />
            </ComposerIconButton>
            <ComposerIconButton
              label="Hand off to an agent"
              onClick={() => insertSnippet("@router ")}
            >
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
        Mention @router or @devin to hand work to an agent.
      </p>
    </form>
  )
}
