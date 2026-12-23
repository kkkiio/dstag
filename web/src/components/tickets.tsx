import { useEffect, useState } from "react"
import {
  Activity,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Eye,
  Ticket,
  X
} from "lucide-react"
import { request, useFeed, type Channel } from "@/lib/channel-api"

type Work = {
  id: string
  title: string
  source: string
  status: "open" | "ended"
  updated: string
  worker: string | null
  state: string | null
  report: string | null
  outcome: string | null
}
type Detail = Pick<Work, "id" | "title" | "source" | "outcome"> & {
  scope: string
  strength: string
  created: string
  ended: string | null
  reason: string | null
  subscriptions: {
    thread: string
    kind: string
    dropped: boolean
  }[]
  inputs: {
    id: string
    kind: string
    context: boolean
    human: boolean
    state: string
    trigger: string | null
    owned: boolean
    handed_back: boolean
    outcome: string | null
  }[]
  assignments: {
    id: string
    worker: string | null
    state: string
    report: string | null
    summary: string | null
    created: string
    started: string | null
    ended: string | null
  }[]
}
const date = (s: string) =>
  new Date(s).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  })

function TicketPanel({ path, close }: { path: string; close: () => void }) {
  const [item, setItem] = useState<Detail>()
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    let timer: number
    async function load() {
      try {
        const next = await request<Detail>(path)
        if (active) {
          setItem(next)
          setError("")
        }
      } catch (e) {
        if (active) {
          setItem(undefined)
          setError((e as Error).message)
        }
      } finally {
        if (active) timer = window.setTimeout(load, 4000)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [path])
  return (
    <aside className="ds-panel">
      <div className="ds-row ds-panel-title">
        <h2>Ticket details</h2>
        <button title="Close details" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !item ? (
        <p className="ds-hint">Loading…</p>
      ) : (
        <div className="ds-scroll ds-detail">
          <small>
            #{item.id} · {item.source} · {date(item.created)}
          </small>
          <h2>{item.title}</h2>
          <h3>Mandate · {item.strength}</h3>
          <p>{item.scope}</p>
          <h3>Threads</h3>
          {item.subscriptions.map((s) => (
            <section key={s.thread}>
              <strong>Thread #{s.thread}</strong>
              <div className="capitalize">
                {s.kind}
                {s.dropped && " · unsubscribed"}
              </div>
            </section>
          ))}
          {!item.subscriptions.length && <p>No subscriptions yet.</p>}
          <h3>Inputs</h3>
          {item.inputs.map((i) => (
            <section key={i.id}>
              <strong>Input #{i.id}</strong>
              <div className="capitalize">
                {i.state}
                {i.context && " · context"}
                {i.owned && " · owned"}
                {i.handed_back && " · handed back"}
                {i.outcome && ` · ${i.outcome}`}
              </div>
              <small>
                {i.kind}
                {i.trigger && ` · Trigger #${i.trigger}`}
              </small>
            </section>
          ))}
          {!item.inputs.length && <p>No inputs yet.</p>}
          <h3>Assignments</h3>
          {item.assignments.map((a) => (
            <section key={a.id}>
              <strong>{a.worker ?? `Assignment #${a.id}`}</strong>
              <div className="capitalize">
                {a.state}
                {a.report && ` · ${a.report}`}
              </div>
              <small>
                {a.started
                  ? `Started ${date(a.started)}`
                  : `Queued ${date(a.created)}`}
                {a.ended && ` · Ended ${date(a.ended)}`}
              </small>
              {a.summary && <p>{a.summary}</p>}
            </section>
          ))}
          {!item.assignments.length && <p>No assignments yet.</p>}
          {item.ended && (
            <>
              <h3>
                {item.outcome} · {date(item.ended)}
              </h3>
              <p>{item.reason}</p>
            </>
          )}
        </div>
      )}
    </aside>
  )
}

export function Tickets({
  channel,
  filter
}: {
  channel: Channel
  filter: string
}) {
  const path = `channels/${channel.id}/tickets`
  const feed = useFeed<Work>(path)
  const [selected, setSelected] = useState("")
  const items = feed.items.filter((t) =>
    `#${t.id} ${t.title} ${t.worker ?? ""} ${t.source}`
      .toLowerCase()
      .includes(filter.trim().toLowerCase())
  )
  return (
    <div className="ds-body">
      <section className="ds-scroll ds-tickets">
        <div className="ds-row">
          <h2>Agent work</h2>
          <small className="ds-row">
            <Eye size={14} />
            Read only
          </small>
        </div>
        {feed.error ? (
          <p role="alert">{feed.error}</p>
        ) : feed.loading ? (
          <p className="ds-hint">Loading tickets…</p>
        ) : (
          !items.length && (
            <div className="ds-empty">
              <Ticket size={36} />
              <h2>{filter ? "No matching tickets" : "No tickets yet"}</h2>
              <p>
                {filter
                  ? "Try another search in the loaded tickets."
                  : "Work accepted by agents in this channel will appear here."}
              </p>
            </div>
          )
        )}
        {(["open", "ended"] as const).map((status) => {
          const rows = items.filter((t) => t.status === status)
          if (!rows.length) return null
          return (
            <section key={status}>
              <h3>
                {status === "open" ? "Open" : "Ended"} · {rows.length}
              </h3>
              {rows.map((t) => {
                const Icon =
                  t.status === "ended"
                    ? CheckCircle2
                    : t.state === "running"
                      ? Activity
                      : CircleDashed
                return (
                  <button
                    key={t.id}
                    className="ds-ticket"
                    aria-current={t.id === selected}
                    onClick={() => setSelected(t.id)}
                  >
                    <Icon size={19} />
                    <span className="min-w-0">
                      <strong className="block truncate">{t.title}</strong>
                      <small>
                        #{t.id} · {t.worker ?? t.source} · {date(t.updated)}
                      </small>
                    </span>
                    <span
                      className="ds-status"
                      data-status={t.outcome ?? t.report ?? t.state}
                    >
                      {t.outcome ?? t.report ?? t.state ?? t.status}
                    </span>
                    <ChevronRight size={16} />
                  </button>
                )
              })}
            </section>
          )
        })}
        {feed.more && (
          <button className="ds-link" onClick={feed.loadMore}>
            Load more tickets
          </button>
        )}
      </section>
      {selected && !feed.error && (
        <TicketPanel
          key={selected}
          path={`${path}/${selected}`}
          close={() => setSelected("")}
        />
      )}
    </div>
  )
}
