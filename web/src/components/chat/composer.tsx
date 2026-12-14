import { useContext, useId, useLayoutEffect, useRef, useState } from "react"
import type { FormEvent, KeyboardEvent } from "react"
import { SendHorizontal } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { RouterContext } from "@/lib/channel-api"
import { cn } from "@/lib/utils"

interface ComposerProps {
  channelName: string
  members?: string[]
  value: string
  onChange: (value: string) => void
  onSend: (text: string) => void
  sending?: boolean
  reply?: boolean
}

export function Composer({
  channelName,
  members = [],
  value,
  onChange,
  onSend,
  sending,
  reply
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const router = useContext(RouterContext)
  const handoff = new RegExp(
    `(^|\\s)@${router.handle}(?![\\p{L}\\p{N}_])`,
    "iu"
  ).test(value)

  const listId = useId()
  const [cursor, setCursor] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const match =
    cursor === null
      ? null
      : value.slice(0, cursor).match(/(?:^|\s)@([^\s@]*)$/u)
  const names = match
    ? [
        router.handle,
        ...new Set(
          members.filter((name) => name.toLowerCase() !== router.handle)
        )
      ].filter((name) => name.toLowerCase().startsWith(match[1].toLowerCase()))
    : []
  const index = active < names.length ? active : 0

  function updateCursor(input: HTMLTextAreaElement) {
    setCursor(
      input.selectionStart === input.selectionEnd ? input.selectionStart : null
    )
    setActive(0)
  }

  const selection = useRef<number | null>(null)
  useLayoutEffect(() => {
    const end = selection.current
    if (end !== null) {
      selection.current = null
      textareaRef.current?.setSelectionRange(end, end)
    }
  })

  function mention(name: string) {
    if (!match || cursor === null) return
    const prefix = value.slice(0, cursor - match[1].length) + name
    const rest = value.slice(cursor).replace(/^[\p{L}\p{N}_-]*/u, "")
    const text = prefix + (/^[\s.,!?，。！？]/u.test(rest) ? "" : " ") + rest
    if (text.length > 16000) return
    selection.current = prefix.length + Number(text[prefix.length] === " ")
    onChange(text)
    setCursor(null)
  }

  function addressRouter() {
    textareaRef.current?.focus()
    if (handoff || sending) return
    const draft = `@${router.handle} ${value}`
    if (draft.length > 16000) return
    selection.current = draft.length
    onChange(draft)
    setCursor(null)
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
    if (event.nativeEvent.isComposing || event.shiftKey) return
    if (names.length) {
      if (event.key === "Escape") {
        event.preventDefault()
        setCursor(null)
        return
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        const next =
          (index + (event.key === "ArrowDown" ? 1 : -1) + names.length) %
          names.length
        setActive(next)
        document
          .getElementById(`${listId}-${next}`)
          ?.scrollIntoView({ block: "nearest" })
        return
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault()
        mention(names[index])
        return
      }
    }
    if (event.key === "Enter") {
      event.preventDefault()
      submit()
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="shrink-0 border-t bg-background px-4 pt-3 pb-4"
    >
      <div className="relative rounded-xl border bg-background shadow-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
        {names.length > 0 && (
          <div
            role="listbox"
            aria-label="Mentions"
            id={listId}
            className="absolute z-20 bottom-full mb-2 left-0 w-72 max-w-full max-h-[min(14rem,35vh)] overflow-y-auto rounded-xl border bg-background p-1 shadow-lg"
          >
            {names.map((name, i) => (
              <div
                role="option"
                aria-label={`@${name}`}
                aria-selected={i === index}
                key={name}
                id={`${listId}-${i}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => mention(name)}
                className={cn(
                  "flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-sm hover:bg-muted",
                  i === index && "bg-violet-50 text-violet-900"
                )}
              >
                <span
                  className={cn(
                    "rounded-md text-xs font-semibold text-white grid size-7 shrink-0 place-items-center",
                    name === router.handle ? "bg-[#3f0e40]" : "bg-[#007a5a]"
                  )}
                >
                  {name.slice(0, 2).toUpperCase()}
                </span>
                <span className="truncate">@{name}</span>
              </div>
            ))}
          </div>
        )}
        <Textarea
          ref={textareaRef}
          value={value}
          aria-autocomplete="list"
          aria-controls={names.length ? listId : undefined}
          aria-activedescendant={
            names.length ? `${listId}-${index}` : undefined
          }
          onBlur={() => setCursor(null)}
          onSelect={(event) => updateCursor(event.currentTarget)}
          onChange={(event) => {
            onChange(event.target.value)
            updateCursor(event.target)
          }}
          onKeyDown={handleKeyDown}
          placeholder={reply ? "Reply in thread" : `Message #${channelName}`}
          maxLength={16000}
          readOnly={sending}
          className="max-h-44 min-h-20 resize-none border-0 px-3 py-2.5 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-between border-t px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={handoff}
              onMouseDown={(event) => event.preventDefault()}
              onClick={addressRouter}
              disabled={
                sending ||
                (!handoff && value.length + router.handle.length + 2 > 16000)
              }
              className="min-h-9 px-3 font-semibold text-[#3f0e40] hover:bg-violet-50 aria-pressed:bg-violet-50"
            >
              @{router.handle}
            </Button>
            {handoff ? (
              <span className="hidden rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700 sm:inline">
                {router.label} mentioned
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
