import { useCallback, useEffect, useState, type FormEvent } from "react"
import {
  ArrowLeft,
  KeyRound,
  ChevronDown,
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
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  request,
  RouterContext,
  type Channel,
  type Viewer
} from "@/lib/channel-api"
import { Chat, SearchResults } from "@/components/chat/chat"
import { Tickets } from "@/components/tickets"
import { passkey } from "@/lib/passkeys"
import "./workspace.css"

function ChannelPurpose({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <button
      type="button"
      className="flex max-w-full items-start gap-1 text-left text-xs leading-5 text-muted-foreground hover:text-foreground"
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      <span
        className={
          expanded
            ? "max-h-[30dvh] overflow-y-auto whitespace-pre-wrap break-words min-w-0"
            : "truncate"
        }
      >
        {text}
      </span>
      <ChevronDown
        size={14}
        className={`mt-0.5 shrink-0 ${expanded ? "rotate-180" : ""}`}
      />
    </button>
  )
}

function ChannelSettings({
  channel,
  router
}: {
  channel: Channel
  router: Viewer["router"]
}) {
  return (
    <div className="ds-preferences">
      <label>
        Channel purpose
        <Textarea
          className="mt-2 min-h-16 max-h-48 resize-y font-normal"
          name="purpose"
          rows={2}
          maxLength={1000}
          defaultValue={channel.purpose}
          placeholder="What is this channel for?"
        />
        <small className="block mt-1 font-normal text-muted-foreground">
          Shared with channel members and agents.
        </small>
      </label>
      <label className="ds-option">
        <input
          type="checkbox"
          name="routerEnabled"
          defaultChecked={channel.routerEnabled}
        />
        <span>
          Enable {router.label} router
          <small>
            Let {router.label} respond when someone mentions @{router.handle}.
          </small>
        </span>
      </label>
      <label>
        Channel prompt
        <Textarea
          className="mt-2 min-h-28 max-h-64 resize-y font-normal"
          name="routerPrompt"
          rows={3}
          maxLength={8000}
          defaultValue={channel.routerPrompt ?? ""}
          placeholder={`How should ${router.label} respond in this channel?`}
        />
      </label>
      <fieldset>
        <legend>Progress details</legend>
        <label className="ds-option">
          <input
            type="radio"
            name="progress"
            value="hidden"
            defaultChecked={!channel.showProgress}
          />
          Hidden
        </label>
        <label className="ds-option">
          <input
            type="radio"
            name="progress"
            value="threads"
            defaultChecked={channel.showProgress}
          />
          Show concise details in threads
        </label>
      </fieldset>
      <label className="ds-option">
        <input
          type="checkbox"
          name="inspect"
          defaultChecked={channel.inspect}
        />
        <span>
          Inspect<small>Show the Tickets tab to channel members.</small>
        </span>
      </label>
    </div>
  )
}

function Brand({ name = "DS Chat" }: { name?: string }) {
  return (
    <div className="ds-brand">
      <span>
        <MessageSquareText size={21} />
      </span>
      <div className="truncate" title={name}>
        {name}
      </div>
    </div>
  )
}

function Login({ reload }: { reload: () => Promise<void> }) {
  const [options, setOptions] = useState<{
    password: boolean
    email: boolean
    passkey: boolean
  }>()
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState("")
  const [sent, setSent] = useState(false)
  const [token] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).get("activate")
  )
  const [confirm] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token") ||
      new URLSearchParams(location.search).get("token")
  )
  useEffect(() => {
    if (token || confirm) history.replaceState(null, "", "/")
    request<NonNullable<typeof options>>("auth-options")
      .then(setOptions)
      .catch((e) => setIssue(e.message))
  }, [token, confirm])
  async function run(action: () => Promise<unknown>, email = false) {
    setPending(true)
    setIssue("")
    try {
      await action()
      if (email) setSent(true)
      else await reload()
    } catch (e) {
      setIssue((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (token || confirm)
      return void run(() =>
        request(token ? "activate" : "email/confirm", {
          token: token || confirm
        })
      )
    const data = Object.fromEntries(new FormData(e.currentTarget))
    if (options?.password) void run(() => request("login", data))
    else if (options?.email) void run(() => request("email/login", data), true)
  }
  return (
    <main className="ds-login">
      <form onSubmit={submit}>
        <Brand />
        <h1>Sign in to your workspace</h1>
        {options &&
          (token || confirm ? (
            <button disabled={pending} className="ds-primary">
              Continue to workspace
            </button>
          ) : (
            <>
              {options.passkey && (
                <button
                  type="button"
                  className="ds-primary"
                  disabled={pending}
                  onClick={() => run(() => passkey("login"))}
                >
                  Sign in with a passkey
                </button>
              )}
              {(options.password || options.email) && (
                <>
                  <label>
                    Email
                    <input
                      type="email"
                      autoComplete="username"
                      required
                      name="email"
                    />
                  </label>
                  {options.password && (
                    <label>
                      Password
                      <input
                        type="password"
                        autoComplete="current-password"
                        required
                        name="password"
                      />
                    </label>
                  )}
                  <button className="ds-primary" disabled={pending}>
                    {options.password ? "Sign in" : "Email me a sign-in link"}
                  </button>
                  {sent && (
                    <p role="status" className="mt-3 text-sm">
                      Check your inbox and open the link in this browser.
                    </p>
                  )}
                </>
              )}
            </>
          ))}
        {issue && <p role="alert">{issue}</p>}
      </form>
    </main>
  )
}

function PasskeyButton() {
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState("")
  return (
    <div className="px-3 pb-2 text-sm">
      <button
        className="flex items-center gap-2"
        disabled={pending}
        onClick={async () => {
          setPending(true)
          try {
            await passkey("register")
            setMessage("Passkey saved")
          } catch (e) {
            setMessage((e as Error).message)
          } finally {
            setPending(false)
          }
        }}
      >
        <KeyRound size={16} />
        Add passkey
      </button>
      {message && (
        <p role="status" className="mt-2 text-xs">
          {message}
        </p>
      )}
    </div>
  )
}

export function App() {
  const [viewer, setViewer] = useState<Viewer | null>()
  const [path, setPath] = useState(location.pathname + location.search)
  const route = path.match(/^\/channels\/(\d+)(\/settings|\/search\?.*)?$/)
  const selected = route?.[1]
  useEffect(() => {
    const navigate = () => {
      setPath(location.pathname + location.search)
      setModal(null)
      setIssue("")
      setTickets(false)
      setFilter("")
    }
    window.addEventListener("popstate", navigate)
    return () => window.removeEventListener("popstate", navigate)
  }, [])
  function navigate(path: string, replace = false) {
    if (location.pathname + location.search !== path) {
      if (replace) history.replaceState(null, "", path)
      else history.pushState(null, "", path)
    }
    setPath(path)
    setIssue("")
  }
  const [showTickets, setTickets] = useState(false)
  const [sidebar, setSidebar] = useState(false)
  const [modal, setModal] = useState<"create" | null>(null)
  const [filter, setFilter] = useState("")
  const query = route?.[2]?.startsWith("/search?")
    ? new URLSearchParams(location.search).get("q") || ""
    : ""
  useEffect(() => setFilter(query), [path, query])
  const [issue, setIssue] = useState("")
  const [pending, setPending] = useState(false)
  const reload = useCallback(async () => {
    const user = await request<Viewer>("me")
    setViewer(user)
    setIssue("")
  }, [])
  function select(id: string) {
    navigate(id ? `/channels/${id}` : "/", !id)
    setSidebar(false)
    setTickets(false)
    setFilter("")
  }
  useEffect(() => {
    const clear = () => {
      setViewer(null)
      setTickets(false)
      setFilter("")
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
  const settings =
    route?.[2] === "/settings" &&
    channel?.id === selected &&
    ["owner", "admin"].includes(channel.role)
  const closeSettings = () => navigate(`/channels/${channel.id}`, true)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setPending(true)
    try {
      const data = new FormData(e.currentTarget)
      if (settings && !modal) {
        const inspect = data.has("inspect")
        const values = {
          inspect,
          devinCloud: viewer?.devinAvailable
            ? data.has("devinCloud")
            : channel.devinCloud,
          serverAgent:
            viewer?.serverAvailable && channel.serverGranted
              ? data.has("serverAgent")
              : channel.serverAgent,
          purpose: String(data.get("purpose") ?? "").trim(),
          routerEnabled: data.has("routerEnabled"),
          routerPrompt: String(data.get("routerPrompt") ?? ""),
          showProgress: data.get("progress") === "threads"
        }
        const changes = Object.entries(values).filter(
          ([key, value]) => channel[key as keyof typeof values] !== value
        )
        const key = String(data.get("openCodeKey") ?? "").trim()
        if (key || data.has("clearKey")) changes.push(["openCodeKey", key])
        if (changes.length)
          await request(
            `channels/${channel.id}/settings`,
            Object.fromEntries(changes)
          )
        await reload()
        if (!inspect) setTickets(false)
        closeSettings()
      } else {
        const result = await request<{ id: string }>(
          "channels",
          Object.fromEntries(data)
        )
        await reload()
        select(result.id)
      }
      setModal(null)
    } catch (e) {
      setIssue((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    setPending(true)
    try {
      await request(
        `channels/${channel.id}/members`,
        Object.fromEntries(new FormData(form))
      )
      await reload()
      form.reset()
    } catch (error) {
      setIssue((error as Error).message)
    } finally {
      setPending(false)
    }
  }
  const settingsPage = settings && (
    <section className="ds-main ds-settings" key={channel.id}>
      <header className="ds-row ds-top">
        <button
          className="ds-mobile"
          title="Channels"
          onClick={() => setSidebar(true)}
        >
          <Menu />
        </button>
        <h1 className="flex-1 truncate">Channel settings</h1>

        <button
          type="button"
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground max-w-[45%]"
          onClick={closeSettings}
        >
          <ArrowLeft size={16} className="shrink-0" />{" "}
          <span className="truncate">Back to #{channel.name}</span>
        </button>
      </header>
      <div className="ds-settings-content">
        <section className="mt-6">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Users size={16} />
            Members ({channel.members.length})
          </h2>
          <ul className="flex flex-wrap gap-2 my-3 max-h-28 overflow-auto">
            {channel.members.map((name, i) => (
              <li
                key={i}
                className="bg-muted rounded-md text-sm px-2 py-1 truncate"
              >
                {name}
              </li>
            ))}
          </ul>
          <form className="flex flex-wrap gap-2" onSubmit={invite}>
            <input
              className="flex-1 min-w-0 rounded-md border text-sm px-3 py-2"
              type="email"
              name="email"
              required
              maxLength={255}
              aria-label="Existing account email"
              placeholder="Existing account email"
            />
            <Button type="submit" variant="outline" disabled={pending}>
              <Plus size={15} />
              Add member
            </Button>
          </form>
        </section>
        <form onSubmit={submit}>
          <ChannelSettings channel={channel} router={viewer.router} />
          {(viewer.devinAvailable ||
            (viewer.serverAvailable && channel.serverGranted)) && (
            <section className="ds-preferences">
              <h2 className="pt-5">Workers</h2>
              {viewer.devinAvailable && (
                <label className="ds-option">
                  <input
                    type="checkbox"
                    name="devinCloud"
                    defaultChecked={channel.devinCloud}
                  />
                  <span>Devin Cloud</span>
                </label>
              )}
              {viewer.serverAvailable && channel.serverGranted && (
                <>
                  <label className="ds-option">
                    <input
                      type="checkbox"
                      name="serverAgent"
                      defaultChecked={channel.serverAgent}
                    />
                    <span>
                      Server Agent
                      <small>Pi · OpenCode Go · GLM-5.3 · High</small>
                    </span>
                  </label>
                  <label>
                    OpenCode API key
                    <input
                      className="block w-full mt-2 rounded-md border px-3 py-2 font-normal"
                      name="openCodeKey"
                      maxLength={4096}
                      type="password"
                      autoComplete="new-password"
                      placeholder={
                        channel.customKey
                          ? "Channel key configured"
                          : "Use deployment key"
                      }
                    />
                  </label>
                  {channel.customKey && (
                    <label className="ds-option">
                      <input type="checkbox" name="clearKey" />
                      <span>Use deployment key</span>
                    </label>
                  )}
                </>
              )}
            </section>
          )}
          {issue && <p role="alert">{issue}</p>}
          <div className="ds-row justify-end border-t pt-5">
            <Button variant="outline" type="button" onClick={closeSettings}>
              Cancel
            </Button>
            <Button
              type="submit"
              className="bg-[#007a5a] text-white hover:bg-[#006449]"
              disabled={pending}
            >
              {pending ? "Saving…" : "Save settings"}
            </Button>
          </div>
        </form>
      </div>
    </section>
  )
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
          <Brand name={viewer.teamName?.trim() || "DS Chat"} />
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
          {viewer.passkeys && <PasskeyButton />}
          <div className="ds-row ds-account">
            <span className="ds-avatar">
              {viewer.name.slice(0, 2).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1 truncate">{viewer.name}</div>
            <button
              title="Sign out"
              onClick={() =>
                request("logout", {})
                  .then(() => select(""))
                  .then(() => window.dispatchEvent(new Event("signed-out")))
                  .catch((e) => setIssue(e.message))
              }
            >
              <LogOut size={17} />
            </button>
          </div>
        </aside>
        {settingsPage || (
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
              <div className="min-w-0 flex-1">
                <h1 className="truncate">
                  {channel ? `# ${channel.name}` : "Welcome"}
                </h1>
                {channel?.purpose && (
                  <ChannelPurpose key={channel.id} text={channel.purpose} />
                )}
              </div>
              {channel && (
                <>
                  <form
                    className="ds-search"
                    role="search"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (!tickets && filter.trim())
                        navigate(
                          `/channels/${channel.id}/search?q=${encodeURIComponent(filter.trim())}`
                        )
                    }}
                  >
                    <Search size={15} />
                    <input
                      type="search"
                      aria-label={
                        tickets ? "Filter tickets" : "Search messages"
                      }
                      placeholder={
                        tickets ? "Filter tickets" : "Search messages"
                      }
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                  </form>
                  {["owner", "admin"].includes(channel.role) && (
                    <button
                      title="Channel settings"
                      aria-label={`Open #${channel.name} settings`}
                      onClick={() => {
                        setIssue("")
                        navigate(`/channels/${channel.id}/settings`)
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
                {channel.inspect && !query && (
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
                  <RouterContext value={viewer.router}>
                    <div className="ds-conversation" hidden={!!query}>
                      <Chat
                        key={channel.id}
                        user={viewer.id}
                        channel={channel}
                      />
                    </div>
                    {query && selected === channel.id && (
                      <SearchResults
                        key={path}
                        channel={channel}
                        user={viewer.id}
                        query={query}
                        close={() => select(channel.id)}
                      />
                    )}
                  </RouterContext>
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
        )}
        {modal && (
          <dialog
            aria-labelledby="dialog-title"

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
                <div className="min-w-0">
                  <h2 id="dialog-title">New channel</h2>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  aria-label="Close"
                  onClick={() => {
                    setModal(null)
                    setIssue("")
                  }}
                >
                  <X />
                </Button>
              </div>
              <label>
                Channel name
                <input required maxLength={80} name="name" type="text" />
              </label>
              {issue && <p role="alert">{issue}</p>}
              <div className="ds-row">
                <button className="ds-primary" disabled={pending}>
                  Create channel
                </button>
              </div>
            </form>
          </dialog>
        )}
      </main>
    </TooltipProvider>
  )
}
