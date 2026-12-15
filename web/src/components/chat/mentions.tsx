import { useContext, useEffect, useRef, useState } from "react"
import { Bot } from "lucide-react"
import {
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@/components/ui/popover"
import { RouterContext } from "@/lib/channel-api"

function Mention({
  text,
  name,
  agent
}: {
  text: string
  name: string
  agent: boolean
}) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  function cancel() {
    window.clearTimeout(timer.current)
  }
  useEffect(() => cancel, [])
  function show() {
    cancel()
    setOpen(true)
  }
  function leave() {
    cancel()
    timer.current = window.setTimeout(() => setOpen(false), 150)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="rounded bg-sky-100 px-0.5 font-medium text-sky-900 hover:bg-sky-200 focus-visible:outline-2"
          onPointerEnter={(e) => {
            if (e.pointerType !== "touch") show()
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== "touch") leave()
          }}
          onFocus={(e) => {
            if (e.currentTarget.matches(":focus-visible")) show()
          }}
          onBlur={leave}
          onClick={(e) => {
            e.preventDefault()
            show()
          }}
        >
          {text}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        collisionPadding={12}
        aria-label={name}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onPointerEnter={cancel}
        onPointerLeave={leave}
        className="w-fit max-w-[min(18rem,90vw)] flex-row items-center gap-3 p-3"
      >
        <span
          aria-hidden
          className={agent ? "ds-avatar ds-agent" : "ds-avatar"}
        >
          {agent ? <Bot size={22} /> : name.slice(0, 2).toUpperCase()}
        </span>
        <div className="min-w-0 break-words">
          <strong>{name}</strong>
          <div className="text-xs text-muted-foreground">
            {agent ? "Channel agent" : "Channel member"}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function MessageText({
  text,
  members
}: {
  text: string
  members: string[]
}) {
  const router = useContext(RouterContext)
  if (!text.includes("@")) return <p>{text}</p>
  const names = [router.handle, ...members]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  const alternatives = names
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")
  const pattern = new RegExp(
    "(?<![\\p{L}\\p{N}_.+%-])(@(?:" + alternatives + "))(?![\\p{L}\\p{N}_-])",
    "giu"
  )
  return (
    <p>
      {text.split(pattern).map((part, i) => {
        if (i % 2 === 0) return part
        const handle = part.slice(1).toLowerCase()
        const agent = handle === router.handle.toLowerCase()
        const name = agent
          ? router.label
          : members.find((n) => n.toLowerCase() === handle)
        return name ? (
          <Mention key={i + part} text={part} name={name} agent={agent} />
        ) : (
          part
        )
      })}
    </p>
  )
}
