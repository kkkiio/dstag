import { createContext, useCallback, useEffect, useState } from "react"

export type Channel = {
  id: string
  name: string
  role: string
  members: string[]
  purpose: string
  workers: {
    assigned: boolean
    editable: boolean
    name: string
    type: string
    model: string | null
    thinking: string | null
    environment: string | null
    transport: string | null
    github: {
      owner: string
      repositories: string[]
      permissions: Record<string, string>
    } | null
    description: string
    enabled: boolean
  }[]
  routerEnabled: boolean
  routerPrompt: string | null
  showProgress: boolean
  inspect: boolean
  wiki: boolean
}
export const RouterContext = createContext({ handle: "ds", label: "DS" })

export type Viewer = {
  router: { handle: string; label: string }
  passkeys: boolean
  teamName: string
  id: string
  name: string
  email: string
  channels: Channel[]
}

export async function request<T>(path: string, data?: unknown): Promise<T> {
  const res = await fetch(
    `/api/${path}`,
    data === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data)
        }
  )
  const value = res.status === 202 ? {} : await res.json().catch(() => null)
  if (
    res.status === 401 &&
    !["login", "email/confirm", "activate"].includes(path)
  )
    window.dispatchEvent(new Event("signed-out"))
  if (!res.ok || !value)
    throw new Error(value?.error ?? `Cannot reach DS Chat (${res.status})`)
  return value
}

export function useFeed<T extends { id: string }>(path: string) {
  const [items, setItems] = useState<T[]>([])
  const [pages, setPages] = useState(1)
  const [more, setMore] = useState(false)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((n) => n + 1), [])
  useEffect(() => {
    let active = true
    let timer: number
    async function load() {
      try {
        const rows: T[] = []
        let hasMore = false
        for (let i = 0; i < pages && active; i++) {
          const before = rows.at(-1)?.id
          const page = await request<T[]>(
            path +
              (before
                ? `${path.includes("?") ? "&" : "?"}before=${before}`
                : "")
          )
          rows.push(...page)
          hasMore = page.length === 50
          if (!hasMore) break
        }
        if (active) {
          setItems(rows)
          setMore(hasMore)
          setError("")
        }
      } catch (e) {
        if (active) {
          setError((e as Error).message)
          setItems([])
        }
      } finally {
        if (active) {
          setLoading(false)
          timer = window.setTimeout(load, 4000)
        }
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [path, pages, revision])
  return {
    items,
    loading,
    error,
    refresh,
    more,
    loadMore: () => setPages((p) => p + 1)
  }
}
