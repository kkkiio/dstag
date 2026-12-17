import { useEffect, useState, type ComponentProps } from "react"
import { BookOpen, Eye, FileText, X } from "lucide-react"
import Markdown, { type ExtraProps } from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  safeImageUrl,
  safeLinkUrl
} from "@/components/chat/mentions"
import { request, type Channel } from "@/lib/channel-api"

type WikiFile = {
  name: string
  content: string
  lines: number | null
  updated: string
}

const date = (s: string) =>
  new Date(s).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  })

const markdownComponents = {
  a: ({
    href,
    title,
    children
  }: ComponentProps<"a"> & ExtraProps) => {
    const safe = safeLinkUrl(href)
    if (!safe) return <span>{children}</span>
    return (
      <a href={safe} title={title} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    )
  },
  img: ({
    src,
    alt,
    title
  }: ComponentProps<"img"> & ExtraProps) => {
    const safe = safeImageUrl(src)
    if (!safe) {
      return alt ? <span className="ds-md-image-fallback">{alt}</span> : null
    }
    return (
      <img
        src={safe}
        alt={alt ?? ""}
        title={title}
        loading="lazy"
        referrerPolicy="no-referrer"
      />
    )
  }
}

function WikiPanel({
  name,
  content,
  updated,
  close
}: {
  name: string
  content: string
  updated: string
  close: () => void
}) {
  return (
    <aside className="ds-panel">
      <div className="ds-row ds-panel-title">
        <h2>{name}</h2>
        <button title="Close file" onClick={close}>
          <X size={19} />
        </button>
      </div>
      <div className="ds-scroll ds-detail">
        <small>Updated {date(updated)}</small>
        <div className="ds-wiki-content">
          <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {content}
          </Markdown>
        </div>
      </div>
    </aside>
  )
}

export function Wiki({ channel }: { channel: Channel }) {
  const [files, setFiles] = useState<WikiFile[]>([])
  const [error, setError] = useState("")
  const [selected, setSelected] = useState("")
  useEffect(() => {
    let active = true
    let timer: number
    async function load() {
      try {
        const next = await request<{ wiki: WikiFile[] }>(
          `channels/${channel.id}/memory`
        )
        if (active) {
          setFiles(next.wiki)
          setError("")
        }
      } catch (e) {
        if (active) {
          setFiles([])
          setError((e as Error).message)
        }
      } finally {
        if (active) timer = window.setTimeout(load, 8000)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [channel.id])
  const open = files.find((f) => f.name === selected)
  return (
    <div className="ds-body">
      <section className="ds-scroll ds-tickets">
        <div className="ds-row">
          <h2>Agent knowledge</h2>
          <small className="ds-row">
            <Eye size={14} />
            Read only
          </small>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : !files.length ? (
          <div className="ds-empty">
            <BookOpen size={36} />
            <h2>The index is empty</h2>
            <p>
              Agents maintain this wiki as they work. Request knowledge through
              Chat.
            </p>
          </div>
        ) : (
          <section>
            <h3>Files · {files.length}</h3>
            {files.map((f) => (
              <button
                key={f.name}
                className="ds-ticket"
                aria-current={f.name === selected}
                onClick={() => setSelected(f.name)}
              >
                <FileText size={19} />
                <span className="min-w-0">
                  <strong className="block truncate">{f.name}</strong>
                  <small>
                    {f.lines ?? 1} lines · updated {date(f.updated)}
                  </small>
                </span>
              </button>
            ))}
          </section>
        )}
      </section>
      {open && (
        <WikiPanel
          key={open.name}
          name={open.name}
          content={open.content}
          updated={open.updated}
          close={() => setSelected("")}
        />
      )}
    </div>
  )
}
