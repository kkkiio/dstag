import { AccountSettings } from "@/components/account-settings"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from "@/components/ui/dropdown-menu"
import { EmailField } from "@/components/email-field"
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  Hash,
  LogOut,
  Mail,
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
import {
  ChannelSettings,
  type SettingsPatch
} from "@/components/channel-settings"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  request,
  ServantContext,
  type Channel,
  type Viewer
} from "@/lib/channel-api"
import { Chat, SearchResults } from "@/components/chat/chat"
import { Tickets } from "@/components/tickets"
import { Wiki } from "@/components/wiki"
import { passkey } from "@/lib/passkeys"
import {
  cleanupExpiredShares,
  clearPendingShareId,
  pendingShareId,
  sharedText,
  storePendingShareId,
  takeShare,
  type IncomingShare
} from "@/lib/share-target"
import "./workspace.css"

const LAST_CHANNEL_KEY = "ds:last-channel"

function shareTargetChannel(viewer: Viewer) {
  const last = localStorage.getItem(LAST_CHANNEL_KEY)
  const writable = viewer.channels.filter((entry) => entry.role !== "guest")
  return writable.find((entry) => entry.id === last) ?? writable[0]
}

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

function Brand({ name = "DS Chat" }: { name?: string }) {
  return (
    <div className="ds-brand">
      <img src="/logo.svg" width="38" height="38" alt="" />
      <div className="truncate" title={name}>
        {name}
      </div>
    </div>
  )
}

type LoginAction = "login" | "passkey" | "email" | "confirm"

function Login({ reload }: { reload: () => Promise<void> }) {
  const [options, setOptions] = useState<{
    password: boolean
    email: boolean
    passkey: boolean
  }>()
  const [pending, setPending] = useState<LoginAction | "">("")
  const [issue, setIssue] = useState("")
  const [sentTo, setSentTo] = useState("")
  const [activate, setActivate] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).get("activate")
  )
  const [confirm, setConfirm] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token") ||
      new URLSearchParams(location.search).get("token")
  )
  useEffect(() => {
    request<NonNullable<typeof options>>("auth-options")
      .then(setOptions)
      .catch((e) => setIssue(e.message))
  }, [])
  async function run(
    action: () => Promise<unknown>,
    mode: LoginAction,
    email?: string
  ) {
    setPending(mode)
    setIssue("")
    try {
      await action()
      if (email) {
        setSentTo(email)
      } else {
        history.replaceState(null, "", "/")
        await reload()
      }
    } catch (e) {
      setIssue((e as Error).message)
    } finally {
      setPending("")
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending) return
    if (activate || confirm)
      return void run(
        () =>
          request(activate ? "activate" : "email/confirm", {
            token: activate || confirm
          }),
        "confirm"
      )
    const data = Object.fromEntries(new FormData(e.currentTarget))
    if (options?.password) void run(() => request("login", data), "login")
    else if (options?.email)
      void run(
        () => request("email/login", data),
        "email",
        typeof data.email === "string" ? data.email.trim() : ""
      )
  }
  function requestNewLink() {
    setActivate("")
    setConfirm("")
    setSentTo("")
    setIssue("")
    history.replaceState(null, "", "/")
  }
  const confirming = Boolean(activate || confirm)
  return (
    <main className="ds-login">
      <form
        onSubmit={submit}
        onInput={(e) => {
          setIssue("")
          if ((e.target as HTMLInputElement).name === "email") setSentTo("")
        }}
      >
        <Brand />
        <h1>Sign in to your workspace</h1>
        {confirming ? (
          <>
            <p className="ds-login-lede">
              Open this link to finish signing in. It can only be used once.
            </p>
            <button disabled={Boolean(pending)} className="ds-primary">
              {pending === "confirm" ? "Signing in…" : "Continue to workspace"}
            </button>
          </>
        ) : (
          options && (
            <>
              {options.passkey && (
                <button
                  type="button"
                  className="ds-primary"
                  disabled={Boolean(pending)}
                  onClick={() => run(() => passkey("login"), "passkey")}
                >
                  {pending === "passkey"
                    ? "Waiting for passkey…"
                    : "Sign in with a passkey"}
                </button>
              )}
              {(options.password || options.email) && (
                <>
                  <EmailField />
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
                  <button className="ds-primary" disabled={Boolean(pending)}>
                    {pending === "email"
                      ? "Sending sign-in link…"
                      : pending === "login"
                        ? "Signing in…"
                        : options.password
                          ? "Sign in"
                          : sentTo
                            ? "Send another sign-in link"
                            : "Email me a sign-in link"}
                  </button>
                  {sentTo && (
                    <div role="status" className="ds-sent">
                      <Mail size={18} />
                      <div>
                        <strong>Check your inbox</strong>
                        <p>We sent a sign-in link to {sentTo}.</p>
                        <p>
                          Open it on any device or browser. It expires in 10
                          minutes.
                        </p>
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )
        )}
        {issue && <p role="alert">{issue}</p>}
        {confirming && issue && (
          <button
            type="button"
            className="ds-secondary"
            disabled={Boolean(pending)}
            onClick={requestNewLink}
          >
            Request a new sign-in link
          </button>
        )}
      </form>
    </main>
  )
}

export function App() {
  const [viewer, setViewer] = useState<Viewer | null>()
  const [path, setPath] = useState(
    location.pathname === "/share" ? "/" : location.pathname + location.search
  )
  const [incomingShare, setIncomingShare] = useState<{
    channelId: string
    share: IncomingShare
  } | null>(null)
  const [shareError, setShareError] = useState("")
  const shareLoad = useRef("")
  const route = path.match(/^\/channels\/(\d+)(\/settings|\/search\?.*)?$/)
  const account = path.split("?")[0] === "/account"
  const selected = account
    ? new URLSearchParams(location.search).get("channel")
    : route?.[1]
  useEffect(() => {
    const navigate = () => {
      setPath(location.pathname + location.search)
      setModal(null)
      setIssue("")
      setTickets(false)
      setShowWiki(false)
      setFilter("")
    }
    window.addEventListener("popstate", navigate)
    return () => window.removeEventListener("popstate", navigate)
  }, [])
  useEffect(() => {
    void cleanupExpiredShares()
    if (location.pathname !== "/share") return
    const params = new URLSearchParams(location.search)
    const id = params.get("id")
    if (id) storePendingShareId(id)
    else if (params.get("error") === "empty")
      setShareError("The shared content was empty.")
    else if (params.get("error"))
      setShareError("Could not read the shared content.")
    history.replaceState(null, "", "/")
  }, [])
  useEffect(() => {
    const match = path.match(/^\/channels\/(\d+)/)
    if (match) localStorage.setItem(LAST_CHANNEL_KEY, match[1])
  }, [path])
  function navigate(path: string, replace = false) {
    if (location.pathname + location.search !== path) {
      if (replace) history.replaceState(null, "", path)
      else history.pushState(null, "", path)
    }
    setPath(path)
    setIssue("")
    setShareError("")
  }
  const [showTickets, setTickets] = useState(false)
  const [showWiki, setShowWiki] = useState(false)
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
    if (id) localStorage.setItem(LAST_CHANNEL_KEY, id)
    navigate(id ? `/channels/${id}` : "/", !id)
    setSidebar(false)
    setTickets(false)
    setShowWiki(false)
    setFilter("")
  }
  useEffect(() => {
    const clear = () => {
      setViewer(null)
      setTickets(false)
      setShowWiki(false)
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
  useEffect(() => {
    if (!viewer) return
    const id = pendingShareId()
    if (!id || shareLoad.current === id) return
    const target = shareTargetChannel(viewer)
    if (!target) {
      setShareError("Create or join a writable Channel to share this content.")
      return
    }
    shareLoad.current = id
    void takeShare(id)
      .then((payload) => {
        clearPendingShareId()
        if (!payload) {
          shareLoad.current = ""
          setShareError("The shared content expired. Try sharing again.")
          return
        }
        setIncomingShare({
          channelId: target.id,
          share: { text: sharedText(payload), files: payload.files }
        })
        select(target.id)
      })
      .catch((error) => {
        clearPendingShareId()
        shareLoad.current = ""
        setShareError((error as Error).message)
      })
  }, [viewer, path])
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
  const tickets = channel?.inspect && showTickets && !showWiki
  const wiki = channel?.wiki && showWiki && !query
  const settings =
    route?.[2] === "/settings" &&
    channel?.id === selected &&
    ["owner", "admin"].includes(channel.role)
  const closeSettings = () => navigate(`/channels/${channel.id}`, true)

  async function saveSetting(patch: SettingsPatch) {
    if (pending) return false
    setPending(true)
    setIssue("")
    try {
      await request(`channels/${channel.id}/settings`, patch)
      await reload()
      if (patch.inspect === false) setTickets(false)
      if (patch.wiki === false) setShowWiki(false)
      return true
    } catch (error) {
      setIssue((error as Error).message)
      return false
    } finally {
      setPending(false)
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setPending(true)
    try {
      const result = await request<{ id: string }>(
        "channels",
        Object.fromEntries(new FormData(e.currentTarget))
      )
      await reload()
      select(result.id)
      setModal(null)
    } catch (e) {
      setIssue((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending) return
    const form = e.currentTarget
    setIssue("")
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
  const accountPage = account && (
    <AccountSettings
      viewer={viewer}
      back={() => navigate(channel ? `/channels/${channel.id}` : "/", true)}
      openSidebar={() => setSidebar(true)}
    />
  )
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
          aria-label={`Back to #${channel.name}`}
          disabled={pending}
          onClick={closeSettings}
        >
          <ArrowLeft size={16} className="shrink-0" />{" "}
          <span className="truncate max-[440px]:hidden">
            Back to #{channel.name}
          </span>
        </button>
      </header>
      <ChannelSettings
        channel={channel}
        servant={viewer.servant}
        save={saveSetting}
        issue={issue}
        pending={pending}
      >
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
            <EmailField invite />
            <Button type="submit" variant="outline" disabled={pending}>
              <Plus size={15} />
              Add member
            </Button>
          </form>
        </section>
      </ChannelSettings>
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
                aria-current={!account && c.id === channel?.id}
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Account menu"
                className="ds-row ds-account w-full text-left hover:bg-white/10 data-[state=open]:bg-white/10"
              >
                <span className="ds-avatar">
                  {viewer.name.slice(0, 2).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate">{viewer.name}</span>
                <ChevronDown size={17} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="start"
              sideOffset={5}
              alignOffset={8}
              className="w-[calc(var(--radix-dropdown-menu-trigger-width)-16px)]"
            >
              <DropdownMenuLabel>
                <div className="truncate">{viewer.name}</div>
                <div
                  className="truncate text-xs font-normal text-muted-foreground"
                  title={viewer.email}
                >
                  {viewer.email}
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  setSidebar(false)
                  if (!account)
                    navigate(
                      channel ? `/account?channel=${channel.id}` : "/account"
                    )
                }}
              >
                <Settings size={17} />
                Account settings
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  void request("logout", {})
                    .then(() => select(""))
                    .then(() => window.dispatchEvent(new Event("signed-out")))
                    .catch((e) => setIssue(e.message))
                }}
              >
                <LogOut size={17} /> Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </aside>
        {accountPage || settingsPage || (
          <section className="ds-main">
            {(issue || shareError) && !modal && (
              <p role="alert">{issue || shareError}</p>
            )}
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
                  {!wiki && (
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
                  )}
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
                {(channel.inspect || channel.wiki) && !query && (
                  <nav aria-label="Channel views" className="ds-tabs">
                    <button
                      aria-current={!tickets && !wiki}
                      onClick={() => {
                        setTickets(false)
                        setShowWiki(false)
                        setFilter("")
                      }}
                    >
                      <MessageSquareText size={16} />
                      Chat
                    </button>
                    {channel.inspect && (
                      <button
                        aria-current={tickets}
                        onClick={() => {
                          setTickets(true)
                          setShowWiki(false)
                          setFilter("")
                        }}
                      >
                        <Ticket size={17} />
                        Tickets
                      </button>
                    )}
                    {channel.wiki && (
                      <button
                        aria-current={wiki}
                        onClick={() => {
                          setTickets(false)
                          setShowWiki(true)
                          setFilter("")
                        }}
                      >
                        <BookOpen size={16} />
                        Wiki
                      </button>
                    )}
                  </nav>
                )}
                {wiki ? (
                  <Wiki key={channel.id} channel={channel} />
                ) : tickets ? (
                  <Tickets key={channel.id} channel={channel} filter={filter} />
                ) : (
                  <ServantContext value={viewer.servant}>
                    <div className="ds-conversation" hidden={!!query}>
                      <Chat
                        key={channel.id}
                        user={viewer.id}
                        channel={channel}
                        incomingShare={
                          incomingShare?.channelId === channel.id
                            ? incomingShare.share
                            : undefined
                        }
                        onIncomingShareConsumed={() => setIncomingShare(null)}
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
                  </ServantContext>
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
