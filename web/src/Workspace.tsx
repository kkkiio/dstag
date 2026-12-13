import { useCallback, useEffect, useState, type FormEvent } from "react"
import {
  Hash,
  LogOut,
  Menu,
  MessageSquareText,
  Plus,
  Search,
  Settings,
  Ticket,
  Users,
  X
} from "lucide-react"
import { TooltipProvider } from "@/components/ui/tooltip"
import { request, type Viewer } from "@/lib/channel-api"
import { Chat } from "@/components/chat/chat"
import { Tickets } from "@/components/tickets"
import "./workspace.css"

function Brand() {
  return (
    <div className="ds-brand">
      <span>
        <MessageSquareText size={21} />
      </span>
      DS Chat
    </div>
  )
}

function Login({ reload }: { reload: () => Promise<void> }) {
  const [issue, setIssue] = useState("")
  const [pending, setPending] = useState(false)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setPending(true)
    try {
      await request("login", Object.fromEntries(new FormData(e.currentTarget)))
      await reload()
    } catch (e) {
      setIssue((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  return (
    <main className="ds-login">
      <form onSubmit={submit}>
        <Brand />
        <h1>Sign in to your workspace</h1>
        <label>
          Email
          <input type="email" autoComplete="username" required name="email" />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete="current-password"
            required
            name="password"
          />
        </label>
        {issue && <p role="alert">{issue}</p>}
        <button className="ds-primary" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  )
}

export function App() {
  const [viewer, setViewer] = useState<Viewer | null>()
  const [selected, setSelected] = useState("")
  const [showTickets, setTickets] = useState(false)
  const [sidebar, setSidebar] = useState(false)
  const [modal, setModal] = useState<"create" | "invite" | "settings" | null>(
    null
  )
  const [filter, setFilter] = useState("")
  const [issue, setIssue] = useState("")
  const [pending, setPending] = useState(false)
  const reload = useCallback(async () => {
    const user = await request<Viewer>("me")
    setViewer(user)
    setIssue("")
  }, [])
  function select(id: string) {
    setSelected(id)
    setSidebar(false)
    setTickets(false)
    setFilter("")
  }
  useEffect(() => {
    const clear = () => {
      setViewer(null)
      select("")
      setModal(null)
      setIssue("")
    }
    window.addEventListener("signed-out", clear)
    reload().catch((e) => setIssue(e.message))
    return () => window.removeEventListener("signed-out", clear)
  }, [reload])
  useEffect(() => {
    if (!viewer) return
    const focus = () => reload().catch((e) => setIssue(e.message))
    window.addEventListener("focus", focus)
    return () => window.removeEventListener("focus", focus)
  }, [viewer, reload])
  if (viewer === undefined)
    return (
      <main className="ds-login">
        <button className="ds-primary" onClick={() => location.reload()}>
          {issue ? `${issue} · Retry` : "Loading…"}
        </button>
      </main>
    )
  if (!viewer) return <Login reload={reload} />
  const channel =
    viewer.channels.find((c) => c.id === selected) ?? viewer.channels[0]
  const tickets = channel?.inspect && showTickets
  const settings = modal === "settings"
  const adding = modal === "create"
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setPending(true)
    try {
      const data = new FormData(e.currentTarget)
      if (settings) {
        const inspect = data.has("inspect")
        await request(`channels/${channel.id}/settings`, { inspect })
        if (!inspect && showTickets) select(channel.id)
        await reload()
      } else {
        const result = await request<{ id: string }>(
          adding ? "channels" : `channels/${channel.id}/members`,
          Object.fromEntries(data)
        )
        await reload()
        if (adding) select(result.id)
      }
      setModal(null)
    } catch (e) {
      setIssue((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  const create = () => {
    setIssue("")
    setModal("create")
  }
  return (
    <TooltipProvider>
      <main className="ds-shell">
        {sidebar && (
          <button
            aria-label="Close navigation"
            className="ds-shade"
            onClick={() => setSidebar(false)}
          />
        )}
        <aside className={`ds-nav ${sidebar ? "shown" : ""}`}>
          <Brand />
          <div className="ds-row ds-nav-title">
            <span>Channels</span>
            <button title="New channel" onClick={create}>
              <Plus size={18} />
            </button>
          </div>
          <nav aria-label="Channels">
            {viewer.channels.map((c) => (
              <button
                key={c.id}
                aria-current={c.id === channel?.id}
                onClick={() => select(c.id)}
              >
                <Hash size={17} />
                <span className="truncate">{c.name}</span>
              </button>
            ))}
            <button onClick={create}>
              <Plus size={17} />
              Add channel
            </button>
          </nav>
          <div className="ds-row ds-account">
            <span className="ds-avatar">
              {viewer.name.slice(0, 2).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1 truncate">{viewer.name}</div>
            <button
              title="Sign out"
              onClick={() =>
                request("logout", {})
                  .then(() => window.dispatchEvent(new Event("signed-out")))
                  .catch((e) => setIssue(e.message))
              }
            >
              <LogOut size={17} />
            </button>
          </div>
        </aside>
        <section className="ds-main">
          {issue && !modal && <p role="alert">{issue}</p>}
          <header className="ds-row ds-top">
            <button
              className="ds-mobile"
              title="Channels"
              onClick={() => setSidebar(true)}
            >
              <Menu />
            </button>
            <h1 className="truncate">
              {channel ? `# ${channel.name}` : "Welcome"}
            </h1>
            {channel && (
              <>
                <label className="ds-search">
                  <Search size={15} />
                  <input
                    type="search"
                    aria-label="Filter loaded items"
                    placeholder={`Filter ${tickets ? "tickets" : "messages"}`}
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                </label>
                <button
                  className="ds-row ds-members"
                  disabled={!["owner", "admin"].includes(channel.role)}
                  onClick={() => {
                    setIssue("")
                    setModal("invite")
                  }}
                  title="Channel members"
                >
                  <Users size={16} />
                  {channel.members}
                  {["owner", "admin"].includes(channel.role) && (
                    <Plus size={14} />
                  )}
                </button>
                {["owner", "admin"].includes(channel.role) && (
                  <button
                    title="Channel settings"
                    aria-label={`Open #${channel.name} settings`}
                    onClick={() => {
                      setIssue("")
                      setModal("settings")
                    }}
                  >
                    <Settings size={18} />
                  </button>
                )}
              </>
            )}
          </header>
          {channel ? (
            <>
              {channel.inspect && (
                <nav aria-label="Channel views" className="ds-tabs">
                  <button
                    aria-current={!tickets}
                    onClick={() => {
                      setTickets(false)
                      setFilter("")
                    }}
                  >
                    <MessageSquareText size={16} />
                    Chat
                  </button>
                  <button
                    aria-current={tickets}
                    onClick={() => {
                      setTickets(true)
                      setFilter("")
                    }}
                  >
                    <Ticket size={17} />
                    Tickets
                  </button>
                </nav>
              )}
              {tickets ? (
                <Tickets key={channel.id} channel={channel} filter={filter} />
              ) : (
                <Chat
                  key={channel.id}
                  user={viewer.id}
                  channel={channel}
                  filter={filter}
                />
              )}
            </>
          ) : (
            <div className="ds-empty">
              <Hash size={36} />
              <h2>Create your first channel</h2>
              <p>Start a private space for conversations and agent work.</p>
              <button className="ds-primary" onClick={create}>
                Create channel
              </button>
            </div>
          )}
        </section>
        {modal && (adding || channel) && (
          <dialog
            ref={(node) => {
              if (node && !node.open) node.showModal()
            }}
            onCancel={() => {
              setModal(null)
              setIssue("")
            }}
          >
            <form onSubmit={submit}>
              <div className="ds-row">
                <h2>
                  {settings
                    ? "Channel settings"
                    : adding
                      ? "New channel"
                      : `Add to #${channel.name}`}
                </h2>
                <button
                  type="button"
                  title="Close"
                  onClick={() => {
                    setModal(null)
                    setIssue("")
                  }}
                >
                  <X size={18} />
                </button>
              </div>
              {settings ? (
                <label className="ds-inspect">
                  <input
                    type="checkbox"
                    name="inspect"
                    defaultChecked={channel.inspect}
                  />
                  <span>
                    Inspect
                    <small>Show Tickets to members of #{channel.name}</small>
                  </span>
                </label>
              ) : (
                <label>
                  {adding ? "Channel name" : "Existing account email"}
                  <input
                    required
                    maxLength={adding ? 80 : 255}
                    name={adding ? "name" : "email"}
                    type={adding ? "text" : "email"}
                  />
                </label>
              )}
              {issue && <p role="alert">{issue}</p>}
              <div className="ds-row">
                {settings && (
                  <button
                    type="button"
                    onClick={() => {
                      setModal(null)
                      setIssue("")
                    }}
                  >
                    Cancel
                  </button>
                )}
                <button className="ds-primary" disabled={pending}>
                  {settings
                    ? "Save settings"
                    : adding
                      ? "Create channel"
                      : "Add member"}
                </button>
              </div>
            </form>
          </dialog>
        )}
      </main>
    </TooltipProvider>
  )
}
