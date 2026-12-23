import { useEffect, useState } from "react"
import { Plus, X, Plug, Settings2 } from "lucide-react"
import { request } from "@/lib/channel-api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

type Server = {
  name: string
  url: string
  installation: string | null
  repositories: "all" | string[] | null
  enabled: boolean
  headers: Record<string, string | null>
}
type Catalog = {
  servers: Server[]
  installations: { key: string; owner: string }[]
  urls: string[]
}
type Repo = { id: string; name: string }
const github = "https://api.githubcopilot.com/mcp/"
const selectClass =
  "block w-full rounded-lg border bg-background px-2 py-1.5 text-sm"

export function McpSettings({ channel }: { channel: string }) {
  const path = `channels/${channel}/mcp`
  const [catalog, setCatalog] = useState<Catalog>()
  const [editing, setEditing] = useState<Server | null>()
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    request<Catalog>(path, { action: "list" })
      .then((result) => {
        if (active) setCatalog(result)
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [path])
  if (!catalog)
    return (
      <p className="py-5 text-sm" role="status">
        {error || "Loading servers…"}
      </p>
    )
  if (editing !== undefined)
    return (
      <ServerForm
        {...{ catalog, path, editing }}
        close={(updated) => {
          if (updated) setCatalog(updated)
          setEditing(undefined)
        }}
      />
    )
  const canAdd = catalog.installations.length + catalog.urls.length > 0
  return (
    <div className="text-sm">
      <section className="flex items-center justify-between gap-2 py-5">
        <h2 className="font-semibold">Remote MCP servers</h2>
        {canAdd && (
          <Button variant="outline" size="sm" onClick={() => setEditing(null)}>
            <Plus />
            Add server
          </Button>
        )}
      </section>
      {!catalog.servers.length && (
        <p className="py-5 text-muted-foreground">
          {canAdd
            ? "No servers connected."
            : "No MCP integrations available for this account."}
        </p>
      )}
      {catalog.servers.map((s) => (
        <section key={s.name} className="flex items-center gap-3 py-4">
          <Plug className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <strong className="break-all">{s.name}</strong>
            <div className="truncate text-muted-foreground">
              {s.installation
                ? `GitHub · ${s.installation} · ${s.repositories === "all" ? "All repositories" : s.repositories?.length + " selected"}`
                : s.url}
            </div>
          </div>
          <span
            className={s.enabled ? "text-[#007a5a]" : "text-muted-foreground"}
          >
            {s.enabled ? "Enabled" : "Disabled"}
          </span>
          <Button
            size="icon-sm"
            aria-label={`Edit ${s.name}`}
            variant="ghost"
            onClick={() => setEditing(s)}
          >
            <Settings2 />
          </Button>
        </section>
      ))}
    </div>
  )
}

function ServerForm({
  catalog,
  path,
  editing,
  close
}: {
  catalog: Catalog
  path: string
  editing: Server | null
  close: (updated?: Catalog) => void
}) {
  const [installation, setInstallation] = useState(
    editing ? editing.installation : (catalog.installations[0]?.key ?? null)
  )
  const [url, setUrl] = useState(editing?.url ?? catalog.urls[0] ?? "")
  const [name, setName] = useState(
    editing?.name ?? (installation ? "github" : "")
  )
  const [enabled, setEnabled] = useState(editing?.enabled ?? true)
  const [scope, setScope] = useState<"all" | string[]>(
    editing?.repositories ?? []
  )
  const [headers, setHeaders] = useState(
    Object.entries(
      editing?.headers ?? (installation ? { "X-MCP-Readonly": "true" } : {})
    ) as [string, string | null][]
  )
  const [repos, setRepos] = useState<Repo[]>()
  const [filter, setFilter] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [tools, setTools] = useState<string[]>()
  const [removing, setRemoving] = useState(false)
  const selected = scope !== "all"
  useEffect(() => {
    if (!installation || !selected) return
    let active = true
    setRepos(undefined)
    request<{ repositories: Repo[] }>(path, {
      action: "repositories",
      installation
    })
      .then((r) => {
        if (active) setRepos(r.repositories)
      })
      .catch((e) => {
        if (active) {
          setRepos([])
          setError(e.message)
        }
      })
    return () => {
      active = false
    }
  }, [installation, path, selected])
  const duplicate = !editing && catalog.servers.some((s) => s.name === name)
  const valid =
    /^[\w-]{1,64}$/.test(name) &&
    !duplicate &&
    (installation
      ? scope === "all" || (scope.length > 0 && scope.length <= 500)
      : catalog.urls.includes(url)) &&
    headers.every(([key]) => /^[\w-]+$/.test(key)) &&
    new Set(headers.map(([k]) => k.toLowerCase())).size === headers.length
  async function submit(action: "test" | "save" | "remove") {
    setPending(true)
    setError("")
    setTools(undefined)
    try {
      const payload = {
        action,
        name,
        url: installation ? github : url,
        installation,
        enabled,
        repositories: installation ? scope : null,
        headers: Object.fromEntries(headers)
      }
      if (action === "test")
        setTools((await request<{ tools: string[] }>(path, payload)).tools)
      else
        close(
          await request<Catalog>(
            path,
            action === "remove" ? { action, name } : payload
          )
        )
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  return (
    <fieldset
      disabled={pending}
      className="ds-mcp-form min-w-0 space-y-4 text-sm"
      onChange={() => {
        setTools(undefined)
        setError("")
        setRemoving(false)
      }}
    >
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">
          {editing ? "Edit server" : "Add MCP server"}
        </h2>
        <Button variant="ghost" size="sm" onClick={() => close()}>
          Cancel
        </Button>
      </div>
      <label className="grid gap-1">
        Name
        <Input
          value={name}
          maxLength={64}
          disabled={!!editing}
          placeholder="my-server"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {duplicate && <p role="alert">This server name is already in use.</p>}
      <label className="grid gap-1">
        Connection
        <select
          className={selectClass}
          value={installation ? "gh:" + installation : "url:" + url}
          onChange={(e) => {
            const v = e.target.value,
              key = v.startsWith("gh:") ? v.slice(3) : null
            setInstallation(key)
            setScope([])
            setFilter("")
            setHeaders(key ? [["X-MCP-Readonly", "true"]] : [])
            if (!key) setUrl(v.slice(4))
            if (!editing) setName(key ? "github" : "")
          }}
        >
          {catalog.installations.map((i) => (
            <option key={i.key} value={"gh:" + i.key}>
              GitHub App · {i.owner} ({i.key})
            </option>
          ))}
          {catalog.urls.map((u) => (
            <option key={u} value={"url:" + u}>
              {u}
            </option>
          ))}
        </select>
      </label>
      {installation && (
        <div className="space-y-2">
          <div className="font-medium">Repository access</div>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="scope"
              checked={!selected}
              onChange={() => setScope("all")}
            />
            All repositories in this installation
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="scope"
              checked={selected}
              onChange={() => setScope([])}
            />
            Only selected repositories{" "}
            {scope !== "all" && `(${scope.length}/500)`}
          </label>
          {scope !== "all" && (
            <div className="rounded-lg border p-2">
              <Input
                type="search"
                placeholder="Find a repository"
                aria-label="Find a repository"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <div className="max-h-48 overflow-auto pt-1">
                {!repos
                  ? "Loading repositories…"
                  : !repos.length
                    ? "No repositories available."
                    : null}
                {repos
                  ?.filter((r) =>
                    r.name.toLowerCase().includes(filter.toLowerCase())
                  )
                  .map((r) => (
                    <label
                      className="flex items-center gap-2 py-1 break-all"
                      key={r.id}
                    >
                      <input
                        type="checkbox"
                        checked={scope.includes(r.id)}
                        disabled={scope.length >= 500 && !scope.includes(r.id)}
                        onChange={(e) =>
                          setScope(
                            e.target.checked
                              ? [...scope, r.id]
                              : scope.filter((id) => id !== r.id)
                          )
                        }
                      />
                      {r.name}
                    </label>
                  ))}
                {repos &&
                  scope
                    .filter((id) => !repos.some((r) => r.id === id))
                    .map((id) => (
                      <label key={id} className="flex gap-2">
                        <input
                          type="checkbox"
                          checked
                          onChange={() =>
                            setScope(scope.filter((i) => i !== id))
                          }
                        />
                        Unavailable repository #{id}
                      </label>
                    ))}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-medium">HTTP headers</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setHeaders([...headers, ["", ""]])
              setTools(undefined)
            }}
          >
            <Plus />
            Add header
          </Button>
        </div>
        {headers.map(([key, value], i) => (
          <div key={i} className="flex gap-2">
            <Input
              aria-label="Header name"
              placeholder="Name"
              value={key}
              onChange={(e) =>
                setHeaders(
                  headers.map((pair, j) =>
                    i === j ? [e.target.value, value ?? ""] : pair
                  )
                )
              }
            />
            <Input
              aria-label="Header value"
              type={/^x-mcp-/i.test(key) ? "text" : "password"}
              autoComplete="off"
              placeholder={
                value === null ? "Saved · enter to replace" : "Value"
              }
              value={value ?? ""}
              onChange={(e) =>
                setHeaders(
                  headers.map((pair, j) =>
                    i === j ? [key, e.target.value] : pair
                  )
                )
              }
            />
            <Button
              variant="ghost"
              size="icon"
              aria-label={"Remove header " + key}
              onClick={() => {
                setHeaders(headers.filter((_, j) => j !== i))
                setTools(undefined)
              }}
            >
              <X />
            </Button>
          </div>
        ))}
      </div>
      <label className="ds-option">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        Enable for this Channel’s Servant
      </label>
      {tools && (
        <details className="break-all text-[#007a5a]">
          <summary>Connected · {tools.length} tools</summary>
          {tools.join(", ")}
        </details>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {editing && (
          <Button
            className="mr-auto"
            variant="destructive"
            onClick={() =>
              removing ? void submit("remove") : setRemoving(true)
            }
          >
            {removing ? "Confirm removal" : "Remove"}
          </Button>
        )}
        <Button
          variant="outline"
          disabled={!valid}
          onClick={() => void submit("test")}
        >
          Test connection
        </Button>
        <Button
          className="bg-[#007a5a] text-white hover:bg-[#006449]"
          disabled={!valid}
          onClick={() => void submit("save")}
        >
          Save server
        </Button>
      </div>
    </fieldset>
  )
}
