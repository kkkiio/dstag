import { useRef } from "react"
import type { FormEvent, KeyboardEvent } from "react"
import { SendHorizontal } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

interface ComposerProps {
  channelName: string
  value: string
  onChange: (value: string) => void
  onSend: (text: string) => void
  sending?: boolean
  reply?: boolean
}

export function Composer({
  channelName,
  value,
  onChange,
  onSend,
  sending,
  reply
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const handoff = /(^|\s)@ds\b/i.test(value)

  function insertDsMention() {
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? value.length
    const end = textarea?.selectionEnd ?? value.length
    const before = value.slice(0, start)
    const after = value.slice(end)
    const prefix = before.length > 0 && !/\s$/.test(before) ? " " : ""
    const snippet = `${prefix}@ds `
    const nextValue = `${before}${snippet}${after}`
    onChange(nextValue)

    window.setTimeout(() => {
      const cursor = start + snippet.length
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(cursor, cursor)
    }, 0)
  }

  function submit() {
    const text = value.trim()
    if (!text || sending) return
    onSend(text)
    textareaRef.current?.focus()
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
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
          placeholder={reply ? "Reply in thread" : `Message #${channelName}`}
          maxLength={16000}
          readOnly={sending}
          className="max-h-44 min-h-20 resize-none border-0 px-3 py-2.5 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-between border-t px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Ask DS"
                  disabled={sending}
                  aria-pressed={handoff}
                  onClick={insertDsMention}
                  className={cn(
                    "px-2 font-semibold text-muted-foreground",
                    handoff &&
                      "bg-violet-50 text-violet-700 hover:bg-violet-100"
                  )}
                >
                  @ds
                </Button>
              </TooltipTrigger>
              <TooltipContent>Ask DS</TooltipContent>
            </Tooltip>
            {handoff ? (
              <span className="hidden rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700 sm:inline">
                DS mentioned
              </span>
            ) : null}
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={sending || !value.trim()}
            className="bg-[#007a5a] text-white hover:bg-[#006449]"
          >
            <SendHorizontal className="size-3.5" />
            Send
          </Button>
        </div>
      </div>
    </form>
  )
}
