import {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType
} from "react"
import { Bot } from "lucide-react"
import Markdown, {
  type Components,
  type ExtraProps,
  type Options
} from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@/components/ui/popover"
import { ServantContext } from "@/lib/channel-api"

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

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  data?: {
    hName?: string
    hProperties?: Record<string, string>
  }
}

type MentionResolution = {
  name: string
  agent: boolean
}

type MentionPluginOptions = {
  pattern: RegExp
  resolve: (part: string) => MentionResolution | null
}

const skippedMentionContainers = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "definition"
])

function walkMentions(
  node: MarkdownNode,
  options: MentionPluginOptions,
  children: MarkdownNode[]
) {
  for (const child of node.children ?? []) {
    if (
      child.type === "text" &&
      typeof child.value === "string" &&
      child.value.includes("@")
    ) {
      const parts = child.value.split(options.pattern)
      parts.forEach((part, index) => {
        if (!part) return
        if (index % 2 === 0) {
          children.push({ ...child, value: part })
          return
        }
        const mention = options.resolve(part)
        if (!mention) {
          children.push({ ...child, value: part })
          return
        }
        children.push({
          type: "ds-mention",
          data: {
            hName: "ds-mention",
            hProperties: {
              text: part,
              name: mention.name,
              agent: mention.agent ? "true" : "false"
            }
          }
        })
      })
      continue
    }
    if (child.children && !skippedMentionContainers.has(child.type)) {
      const next: MarkdownNode[] = []
      walkMentions(child, options, next)
      child.children = next
    }
    children.push(child)
  }
}

function remarkMentions(options: MentionPluginOptions) {
  return (tree: MarkdownNode) => {
    const children: MarkdownNode[] = []
    walkMentions(tree, options, children)
    tree.children = children
  }
}

function safeUrl(value: string | undefined, protocols: readonly string[]) {
  if (!value) return null
  const trimmed = value.trim()
  try {
    const url = new URL(trimmed)
    return protocols.includes(url.protocol) ? trimmed : null
  } catch {
    return null
  }
}

const linkProtocols = ["http:", "https:", "mailto:"]
const imageProtocols = ["http:", "https:"]

export function safeLinkUrl(value: string | undefined) {
  return safeUrl(value, linkProtocols)
}

export function safeImageUrl(value: string | undefined) {
  return safeUrl(value, imageProtocols)
}

function transformUrl(url: string, key: string) {
  if (key === "src") return safeImageUrl(url) ?? ""
  return safeLinkUrl(url) ?? ""
}

type MentionProps = {
  text?: string
  name?: string
  agent?: string
}

function MarkdownMention({
  text = "",
  name = "",
  agent = "false"
}: MentionProps) {
  return <Mention text={text} name={name} agent={agent === "true"} />
}

function MarkdownLink({
  href,
  title,
  children
}: ComponentProps<"a"> & ExtraProps) {
  const safe = safeLinkUrl(href)
  if (!safe) return <span>{children}</span>
  return (
    <a href={safe} title={title} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

function MarkdownImage({
  src,
  alt,
  title
}: ComponentProps<"img"> & ExtraProps) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  const safe = safeImageUrl(src)
  if (!safe) {
    return alt ? <span className="ds-md-image-fallback">{alt}</span> : null
  }
  if (failed) {
    return (
      <span className="ds-md-image-fallback">
        {alt || "Image"}
        <a href={safe} title={title} target="_blank" rel="noopener noreferrer">
          Open image
        </a>
      </span>
    )
  }
  return (
    <a
      className="ds-md-image"
      href={safe}
      title={title}
      target="_blank"
      rel="noopener noreferrer"
    >
      <img
        src={safe}
        alt={alt ?? ""}
        title={title}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    </a>
  )
}

function MarkdownTable({ children }: ComponentProps<"table"> & ExtraProps) {
  return (
    <div className="ds-md-table-wrap">
      <table>{children}</table>
    </div>
  )
}

type MarkdownComponents = Components & {
  "ds-mention": ComponentType<MentionProps>
}

const components: MarkdownComponents = {
  "ds-mention": MarkdownMention,
  a: MarkdownLink,
  img: MarkdownImage,
  table: MarkdownTable
}

type MarkdownMessageProps = {
  text: string
  members: string[]
  handle: string
  label: string
  mentionKey: string
}

const MarkdownMessage = memo(
  function MarkdownMessage({
    text,
    members,
    handle,
    label,
    mentionKey
  }: MarkdownMessageProps) {
    return useMemo(() => {
      const names = [handle, ...members]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)
      const alternatives = names
        .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|")
      const pattern =
        names.length && text.includes("@")
          ? new RegExp(
              "(?<![\\p{L}\\p{N}_.+%-])(@(?:" +
                alternatives +
                "))(?![\\p{L}\\p{N}_-])",
              "giu"
            )
          : null
      const resolve = (part: string): MentionResolution | null => {
        const mentionHandle = part.slice(1).toLowerCase()
        const agent = mentionHandle === handle.toLowerCase()
        const name = agent
          ? label
          : members.find((n) => n.toLowerCase() === mentionHandle)
        return name ? { name, agent } : null
      }
      const remarkPlugins: NonNullable<Options["remarkPlugins"]> = [remarkGfm]
      if (pattern) remarkPlugins.push([remarkMentions, { pattern, resolve }])
      return (
        <div className="ds-md">
          <Markdown
            remarkPlugins={remarkPlugins}
            components={components}
            urlTransform={transformUrl}
          >
            {text}
          </Markdown>
        </div>
      )
    }, [mentionKey, text])
  },
  (prev, next) => prev.text === next.text && prev.mentionKey === next.mentionKey
)

export function MessageText({
  text,
  members
}: {
  text: string
  members: string[]
}) {
  const router = useContext(ServantContext)
  const mentionKey = JSON.stringify([router.handle, router.label, ...members])
  return (
    <MarkdownMessage
      text={text}
      members={members}
      handle={router.handle}
      label={router.label}
      mentionKey={mentionKey}
    />
  )
}
