import { useLayoutEffect, useRef, useState } from "react"
import {
  CircleCheck,
  CircleAlert,
  CircleStop,
  Clock,
  Bot,
  Hash,
  MessageSquare,
  SmilePlus,
  X
} from "lucide-react"
import { request, useFeed, type Channel } from "@/lib/channel-api"
import { Composer } from "./composer"

const progressStates = {
  working: [Clock, "Working on the request"],
  complete: [CircleCheck, "DS finished this turn"],
  failed: [CircleAlert, "Couldn’t complete the request"],
  stopped: [CircleStop, "Request stopped"]
} as const

function AgentDetails({ state }: { state: keyof typeof progressStates }) {
  const [Icon, label] = progressStates[state]
  return (
    <div
      className="ds-progress"
      data-state={state}
      role="status"
      aria-label="Agent details"
    >
      <Icon size={15} aria-hidden="true" />
      {label}
    </div>
  )
}

type Message = {
  progress: keyof typeof progressStates | null
  id: string
  author: string
  kind: "user" | "agent" | "system"
  content: string
  time: string
  replies: number
  reactions: { emoji: string; count: number; active: boolean }[]
}
type Props = { user: string; channel: Channel; filter: string }

function Entry({
  item,
  open,
  react
}: {
  item: Message
  open?: () => void
  react?: (emoji: string) => void
}) {
  const [picker, setPicker] = useState(false)
  const agent = item.kind !== "user"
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
        <div className="flex items-baseline gap-2">
          <strong className="truncate">{item.author}</strong>
          {agent && <small>APP</small>}
          <time title={new Date(item.time).toLocaleString()}>
            {new Date(item.time).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit"
            })}
          </time>
        </div>
        <p>{item.content}</p>
        {item.reactions.map((r) => (
          <button
            key={r.emoji}
            className="ds-reaction"
            aria-pressed={r.active}
            disabled={!react}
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
    </article>
  )
}

function Timeline({
  channel,
  user,
  filter,
  root,
  onChange
}: { root?: Message; onChange?: () => void } & Props) {
  const base = `channels/${channel.id}/messages`
  const path = base + (root ? `?root=${root.id}` : "")
  const feed = useFeed<Message>(path)
  const key = `ds:${user}:${path}`
  const [draft, setDraft] = useState(() => sessionStorage.getItem(key) ?? "")
  const [sending, setSending] = useState(false)
  const [issue, setIssue] = useState("")
  const [thread, setThread] = useState("")
  const parent = feed.items.find((m) => m.id === thread)
  const viewport = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const previousHeight = useRef(0)
  const guest = channel.role === "guest"
  const rows = feed.items
    .filter((m) =>
      `${m.author} ${m.content}`
        .toLowerCase()
        .includes(filter.trim().toLowerCase())
    )
    .reverse()
  useLayoutEffect(() => {
    const view = viewport.current
    if (!view) return
    if (previousHeight.current) {
      view.scrollTop += view.scrollHeight - previousHeight.current
      previousHeight.current = 0
    } else if (stick.current && !filter) view.scrollTop = view.scrollHeight
  }, [feed.items, filter])
  function edit(text: string) {
    setDraft(text)
    if (text) sessionStorage.setItem(key, text)
    else sessionStorage.removeItem(key)
  }
  async function send(content: string) {
    setSending(true)
    try {
      await request(path, { content })
      setIssue("")
      edit("")
      stick.current = true
      feed.refresh()
      onChange?.()
    } catch (e) {
      setIssue((e as Error).message)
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
          {root ? (
            <div className="ds-root">
              <Entry item={root} />
              {channel.showProgress && root.progress && (
                <AgentDetails state={root.progress} />
              )}
            </div>
          ) : (
            !feed.more &&
            !filter && (
              <div className="ds-start">
                <Hash />
                <h2>{channel.name}</h2>
                <p>This is the beginning of #{channel.name}.</p>
              </div>
            )
          )}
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
                {filter
                  ? "No matches in loaded messages."
                  : root
                    ? "No replies yet."
                    : "Start the conversation."}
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
        {!guest && !feed.error && (
          <Composer
            channelName={channel.name}
            reply={!!root}
            value={draft}
            onChange={edit}
            onSend={send}
            sending={sending}
          />
        )}
      </section>
      {parent && (
        <aside className="ds-panel">
          <div className="ds-row ds-panel-title">
            <h2>Thread</h2>
            <button title="Close thread" onClick={() => setThread("")}>
              <X size={19} />
            </button>
          </div>
          <Timeline
            key={parent.id}
            root={parent}
            user={user}
            channel={channel}
            filter=""
            onChange={feed.refresh}
          />
        </aside>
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
