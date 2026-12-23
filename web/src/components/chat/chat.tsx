import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  Check,
  CircleCheck,
  Forward,
  CircleAlert,
  CircleStop,
  Clock,
  Bot,
  MessageSquare,
  SmilePlus,
  X
} from "lucide-react"
import {
  request,
  ServantContext,
  useFeed,
  type Channel
} from "@/lib/channel-api"
import { MessageText } from "./mentions"
import { ThreadPanel } from "./thread-panel"
import { Composer } from "./composer"
import type { IncomingShare } from "@/lib/share-target"

const progressStates = {
  working: [Clock, "is processing this turn"],
  complete: [CircleCheck, "finished this turn"],
  forwarded: [Forward, "forwarded the request"],
  failed: [CircleAlert, "couldn’t process the request"],
  no_reply: [CircleAlert, "didn’t reply"],
  stopped: [CircleStop, "accepted the stop request"]
} as const

const receipts = new Map([
  ["✅", "handled this message"],
  ["👀", "is processing this message"],
  ["❌", "couldn’t respond to this message"]
])

function TypingIndicator() {
  const router = useContext(ServantContext)
  return (
    <div className="ds-typing" role="status" aria-label="Agent activity">
      {`${router.label} is typing`}
      <span className="ds-typing-dots" aria-hidden="true">
        ......
      </span>
    </div>
  )
}

function AgentDetails({ state }: { state: keyof typeof progressStates }) {
  const router = useContext(ServantContext)
  const [Icon, label] = progressStates[state]
  return (
    <div
      className="ds-progress"
      data-state={state}
      role="status"
      aria-label="Agent details"
    >
      <Icon size={15} aria-hidden="true" />
      {router.label} {label}
    </div>
  )
}

type Attachment = {
  id: string
  name: string
  content_type: string
  size: number
  url: string
}

type Message = {
  root: string | null
  progress: keyof typeof progressStates | null
  activity: "working" | null
  id: string
  author: string
  kind: "user" | "agent" | "system"
  content: string
  time: string
  replies: number
  attachments: Attachment[]
  reactions: {
    emoji: string
    count: number
    active: boolean
    agents?: string[]
  }[]
}
type Props = {
  user: string
  channel: Channel
  incomingShare?: IncomingShare
  onIncomingShareConsumed?: () => void
}

function MessageImage({ attachment }: { attachment: Attachment }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [attachment.url])
  if (failed) {
    return (
      <span className="ds-attachment-fallback">
        <span className="truncate">{attachment.name || "Image"}</span>
        <a href={attachment.url} target="_blank" rel="noopener noreferrer">
          Open image
        </a>
      </span>
    )
  }
  return (
    <a
      className="ds-attachment"
      href={attachment.url}
      target="_blank"
      rel="noopener noreferrer"
      title={attachment.name}
    >
      <img
        src={attachment.url}
        alt={attachment.name}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </a>
  )
}

function MessageAttachments({ attachments }: { attachments: Attachment[] }) {
  if (!attachments.length) return null
  return (
    <div
      className={`ds-attachments ${
        attachments.length === 1
          ? "ds-attachments-single"
          : "ds-attachments-grid"
      }`}
    >
      {attachments.map((attachment) => (
        <MessageImage key={attachment.id} attachment={attachment} />
      ))}
    </div>
  )
}

function Entry({
  members,
  item,
  open,
  react
}: {
  members: string[]
  item: Message
  open?: () => void
  react?: (emoji: string) => void
}) {
  const [picker, setPicker] = useState(false)
  const agent = item.kind !== "user"
  const router = useContext(ServantContext)
  const receipt = item.reactions.find(
    (r) => r.agents?.length && receipts.has(r.emoji)
  )
  const status = receipt && `${router.label} ${receipts.get(receipt.emoji)}`
  const reactions = item.reactions.flatMap((r) => {
    if (!r.agents?.length || !receipts.has(r.emoji)) return [r]
    const count = r.count - r.agents.length
    return count > 0 ? [{ ...r, count, agents: [] }] : []
  })
  return (
    <article className="ds-message">
      <span className={`ds-avatar ${agent ? "ds-agent" : ""}`}>
        {agent ? (
          <Bot size={22} />
        ) : (
          item.author
            .split(/\s+/)
            .slice(0, 2)
            .map((w) => w[0])
            .join("")
            .toUpperCase()
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="ds-message-meta">
          <strong className="truncate">{item.author}</strong>
          {agent && <small>APP</small>}
          {receipt && (
            <span
              role="img"
              aria-label={status}
              title={status}
              className="self-center text-xs"
            >
              {receipt.emoji === "✅" ? (
                <Check className="text-[#007a5a]" size={15} strokeWidth={3} />
              ) : (
                receipt.emoji
              )}
            </span>
          )}
          <time title={new Date(item.time).toLocaleString()}>
            {new Date(item.time).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit"
            })}
          </time>
          {(react || open) && (
            <div className="ds-actions">
              {react && (
                <button title="Add reaction" onClick={() => setPicker(!picker)}>
                  <SmilePlus size={16} />
                </button>
              )}
              {open && (
                <button title="Open thread" onClick={open}>
                  <MessageSquare size={16} />
                </button>
              )}
            </div>
          )}
        </div>
        {item.content.trim() ? (
          <MessageText text={item.content} members={members} />
        ) : null}
        <MessageAttachments attachments={item.attachments ?? []} />
        {reactions.map((r) => (
          <button
            key={r.emoji}
            className="ds-reaction"
            aria-pressed={r.active}
            disabled={!react}
            title={
              r.agents?.length ? `${r.agents.join(", ")} reacted` : undefined
            }
            onClick={() => react?.(r.emoji)}
          >
            {r.emoji} {r.count}
          </button>
        ))}
        {open && item.replies > 0 && (
          <button className="ds-link" onClick={open}>
            <MessageSquare size={14} />
            {item.replies} {item.replies === 1 ? "reply" : "replies"}
          </button>
        )}
        {picker && (
          <div className="ds-picker">
            {["👍", "❤️", "🎉", "👀", "✅"].map((emoji) => (
              <button
                key={emoji}
                onClick={() => {
                  setPicker(false)
                  react?.(emoji)
                }}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  )
}

function Timeline({
  channel,
  user,
  root,
  onChange,
  incomingShare,
  onIncomingShareConsumed
}: { root?: Message; onChange?: () => void } & Props) {
  const base = `channels/${channel.id}/messages`
  const path = base + (root ? `?root=${root.id}` : "")
  const feed = useFeed<Message>(path)
  const key = `ds:${user}:${path}`
  const [draft, setDraft] = useState(() => sessionStorage.getItem(key) ?? "")
  const handledShare = useRef<IncomingShare | null>(null)
  const [sending, setSending] = useState(false)
  const [issue, setIssue] = useState("")
  const [thread, setThread] = useState("")
  const parent = feed.items.find((m) => m.id === thread)
  const [liveRoot, setLiveRoot] = useState(root)
  useEffect(() => setLiveRoot(root), [root])
  useEffect(() => {
    if (!root) return
    const rootId = root.id
    let active = true
    async function refreshRoot() {
      try {
        const [next] = await request<Message[]>(`${base}?message=${rootId}`)
        if (active && next) setLiveRoot(next)
      } catch {
        return
      }
    }
    void refreshRoot()
    const timer = window.setInterval(refreshRoot, 4000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [base, root])
  const viewport = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const previousHeight = useRef(0)
  const guest = channel.role === "guest"
  const rows = [...feed.items].reverse()
  useLayoutEffect(() => {
    const view = viewport.current
    if (!view) return
    if (previousHeight.current) {
      view.scrollTop += view.scrollHeight - previousHeight.current
      previousHeight.current = 0
    } else if (stick.current) view.scrollTop = view.scrollHeight
  }, [feed.items])
  useLayoutEffect(() => {
    const view = viewport.current!
    const observer = new ResizeObserver(() => {
      if (stick.current && view.clientHeight) view.scrollTop = view.scrollHeight
    })
    observer.observe(view)
    return () => observer.disconnect()
  }, [])
  function edit(text: string) {
    setDraft(text)
    if (text) sessionStorage.setItem(key, text)
    else sessionStorage.removeItem(key)
  }
  useEffect(() => {
    if (!incomingShare || root || handledShare.current === incomingShare) return
    handledShare.current = incomingShare
    if (incomingShare.text) {
      const next = (
        draft.trim() ? `${draft}\n${incomingShare.text}` : incomingShare.text
      ).slice(0, 16000)
      edit(next)
    }
    if (!incomingShare.files.length) onIncomingShareConsumed?.()
  }, [incomingShare])
  async function send(content: string, attachments: string[]) {
    setSending(true)
    try {
      await request(path, { content, attachments })
      setIssue("")
      edit("")
      stick.current = true
      feed.refresh()
      onChange?.()
      return true
    } catch (e) {
      setIssue((e as Error).message)
      return false
    } finally {
      setSending(false)
    }
  }
  return (
    <>
      <section className="ds-timeline">
        <div
          ref={viewport}
          className="ds-scroll"
          onScroll={(e) => {
            const v = e.currentTarget
            stick.current = v.scrollHeight - v.scrollTop - v.clientHeight < 80
          }}
        >
          {liveRoot ? (
            <div className="ds-root">
              <Entry members={channel.members} item={liveRoot} />
              {channel.showProgress && liveRoot.progress && (
                <AgentDetails state={liveRoot.progress} />
              )}
            </div>
          ) : null}
          {feed.more && (
            <button
              className="ds-link mx-auto"
              onClick={() => {
                previousHeight.current = viewport.current?.scrollHeight ?? 0
                feed.loadMore()
              }}
            >
              Load earlier messages
            </button>
          )}
          {feed.loading ? (
            <p className="ds-hint">Loading messages…</p>
          ) : feed.error ? (
            <p role="alert">{feed.error}</p>
          ) : (
            !rows.length && (
              <p className="ds-hint">
                {root ? "No replies yet." : "Start the conversation."}
              </p>
            )
          )}
          {rows.map((m, i) => {
            const day = new Date(m.time).toLocaleDateString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
              year: "numeric"
            })
            return (
              <div key={m.id}>
                {(!i ||
                  new Date(rows[i - 1].time).toDateString() !==
                    new Date(m.time).toDateString()) && (
                  <div className="ds-day">{day}</div>
                )}
                <Entry
                  members={channel.members}
                  item={m}
                  open={root ? undefined : () => setThread(m.id)}
                  react={
                    guest
                      ? undefined
                      : async (emoji) => {
                          try {
                            await request(`${base}/${m.id}/reactions`, {
                              emoji
                            })
                            setIssue("")
                            feed.refresh()
                          } catch (e) {
                            setIssue((e as Error).message)
                          }
                        }
                  }
                />
              </div>
            )
          })}
        </div>
        {issue && <p role="alert">{issue}</p>}
        {(liveRoot?.activity ?? rows.some((m) => m.activity)) && (
          <TypingIndicator />
        )}
        {!guest && !feed.error && (
          <Composer
            channelId={channel.id}
            channelName={channel.name}
            members={channel.members}
            reply={!!root}
            value={draft}
            onChange={edit}
            onSend={send}
            sending={sending}
            incomingFiles={root ? undefined : incomingShare?.files}
            onIncomingFilesConsumed={root ? undefined : onIncomingShareConsumed}
          />
        )}
      </section>
      {parent && (
        <ThreadPanel close={() => setThread("")}>
          <Timeline
            key={parent.id}
            root={parent}
            user={user}
            channel={channel}
            onChange={feed.refresh}
          />
        </ThreadPanel>
      )}
    </>
  )
}

export function Chat(props: Props) {
  return (
    <div className="ds-body">
      <Timeline {...props} />
    </div>
  )
}

export function SearchResults({
  channel,
  user,
  query,
  close
}: Props & { query: string; close: () => void }) {
  const base = `channels/${channel.id}/messages`
  const feed = useFeed<Message>(`${base}?q=${encodeURIComponent(query)}`)
  const [root, setRoot] = useState<Message>()
  const [issue, setIssue] = useState("")
  async function open(item: Message) {
    try {
      const parent = item.root
        ? (await request<Message[]>(`${base}?message=${item.root}`))[0]
        : item
      if (!parent) throw new Error("Thread unavailable")
      setRoot(parent)
      setIssue("")
    } catch (e) {
      setIssue((e as Error).message)
    }
  }
  return (
    <div className="ds-body">
      <section className="ds-timeline" aria-label="Search results">
        <div className="ds-row ds-panel-title">
          <h2 className="truncate">Results for “{query}”</h2>
          <button aria-label="Close search" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <div className="ds-scroll">
          {(issue || feed.error) && <p role="alert">{issue || feed.error}</p>}
          {feed.loading ? (
            <p className="ds-hint">Searching…</p>
          ) : (
            !feed.items.length &&
            !feed.error && <p className="ds-hint">No matching messages.</p>
          )}
          {feed.items.map((m) => (
            <div className="border-b py-3" key={m.id}>
              <div className="flex items-center justify-between px-6 text-xs text-muted-foreground">
                {new Date(m.time).toLocaleDateString()}
                <button className="ds-link" onClick={() => open(m)}>
                  View thread
                </button>
              </div>
              <Entry members={channel.members} item={m} open={() => open(m)} />
            </div>
          ))}
          {feed.more && (
            <button className="ds-link mx-auto" onClick={feed.loadMore}>
              More results
            </button>
          )}
        </div>
      </section>
      {root && (
        <ThreadPanel close={() => setRoot(undefined)}>
          <Timeline
            key={root.id}
            root={root}
            user={user}
            channel={channel}
            onChange={feed.refresh}
          />
        </ThreadPanel>
      )}
    </div>
  )
}
