import { useEffect, useState } from "react"
import { ArrowLeft, CircleCheck, KeyRound, Menu } from "lucide-react"
import { Button } from "@/components/ui/button"
import { request, type Viewer } from "@/lib/channel-api"
import { passkey } from "@/lib/passkeys"

type SavedKey = { createdAt: number; lastUsedAt: number | null }

function Passkeys() {
  const [keys, setKeys] = useState<SavedKey[]>()
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let active = true
    request<SavedKey[]>("me/passkeys")
      .then((data) => {
        if (active) setKeys(data)
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [revision])
  function refresh() {
    setError("")
    setKeys(undefined)
    setRevision((v) => v + 1)
  }
  async function register() {
    setPending(true)
    setSaved(false)
    setError("")
    try {
      await passkey("register")
      setSaved(true)
      refresh()
    } catch (e) {
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Passkey setup was cancelled or timed out."
          : (e as Error).message
      )
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="py-6">
      <h2 className="text-base font-semibold">
        Passkeys{keys && ` (${keys.length})`}
      </h2>
      <div role="status">
        {saved && (
          <p className="mt-3 flex items-center gap-2 text-sm text-[#007a5a]">
            <CircleCheck size={16} />
            Passkey saved
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3">
          {error}
        </p>
      )}
      {keys ? (
        <>
          {keys.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              No passkeys saved yet.
            </p>
          ) : (
            <ul className="divide-y">
              {keys.map(({ createdAt, lastUsedAt }, i) => (
                <li key={i} className="flex items-center gap-3 py-4">
                  <KeyRound
                    size={18}
                    className="shrink-0 text-muted-foreground"
                  />
                  <div className="text-sm">
                    <div>Added {new Date(createdAt).toLocaleString()}</div>
                    <div className="mt-1 text-muted-foreground">
                      {lastUsedAt
                        ? "Last used " + new Date(lastUsedAt).toLocaleString()
                        : "Not used yet"}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Button
            className="mt-3 bg-[#007a5a] text-white hover:bg-[#006449]"
            disabled={pending}
            onClick={register}
          >
            {pending
              ? "Adding passkey…"
              : keys.length
                ? "Add another passkey"
                : "Add passkey"}
          </Button>
        </>
      ) : error ? (
        <Button variant="outline" onClick={refresh}>
          Retry
        </Button>
      ) : (
        <p className="mt-3 text-sm">Loading passkeys…</p>
      )}
    </section>
  )
}

export function AccountSettings({
  viewer,
  back,
  openSidebar
}: {
  viewer: Viewer
  back: () => void
  openSidebar: () => void
}) {
  return (
    <section className="ds-main ds-settings">
      <header className="ds-row ds-top">
        <button className="ds-mobile" title="Channels" onClick={openSidebar}>
          <Menu />
        </button>
        <h1 className="flex-1 truncate">Account settings</h1>
        <button aria-label="Back to workspace" onClick={back}>
          <ArrowLeft size={18} />
        </button>
      </header>
      <div className="ds-settings-content">
        <div className="flex items-center gap-3 border-b py-6">
          <span className="ds-avatar">
            {viewer.name.slice(0, 2).toUpperCase()}
          </span>
          <div className="min-w-0 wrap-anywhere">
            <strong>{viewer.name}</strong>
            <p className="text-sm text-muted-foreground">{viewer.email}</p>
          </div>
        </div>
        {viewer.passkeys && <Passkeys />}
      </div>
    </section>
  )
}
