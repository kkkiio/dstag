export type SharedPayload = {
  title: string
  text: string
  url: string
  files: File[]
}

export type IncomingShare = {
  text: string
  files: File[]
}

type ShareFileMeta = {
  name: string
  type: string
  size: number
}

type ShareMeta = {
  title: string
  text: string
  url: string
  createdAt: number
  files: ShareFileMeta[]
}

const SHARE_CACHE = "dstag-share-target-v1"
const SHARE_PREFIX = "/__dstag_share/"
const PENDING_KEY = "ds:pending-share"
const SHARE_TTL = 10 * 60 * 1000

function shareKey(id: string, name: string) {
  return new URL(
    `${SHARE_PREFIX}${encodeURIComponent(id)}/${name}`,
    window.location.origin
  ).href
}

export function storePendingShareId(id: string) {
  try {
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ id, expiresAt: Date.now() + SHARE_TTL })
    )
  } catch {
    return
  }
}

export function pendingShareId(): string {
  try {
    const raw = localStorage.getItem(PENDING_KEY)
    if (!raw) return ""
    const value = JSON.parse(raw) as { id?: unknown; expiresAt?: unknown }
    if (
      typeof value.id !== "string" ||
      typeof value.expiresAt !== "number" ||
      value.expiresAt < Date.now()
    ) {
      localStorage.removeItem(PENDING_KEY)
      return ""
    }
    return value.id
  } catch {
    return ""
  }
}

export function clearPendingShareId() {
  try {
    localStorage.removeItem(PENDING_KEY)
  } catch {
    return
  }
}

export function sharedText(payload: SharedPayload) {
  const parts: string[] = []
  for (const value of [payload.title, payload.text, payload.url]) {
    const trimmed = value.trim()
    if (trimmed && !parts.includes(trimmed)) parts.push(trimmed)
  }
  return parts.join("\n")
}

async function discardShare(cache: Cache, id: string, fileCount: number) {
  const keys = [shareKey(id, "meta")]
  for (let index = 0; index < fileCount; index++) {
    keys.push(shareKey(id, `file/${index}`))
  }
  await Promise.all(keys.map((key) => cache.delete(key)))
}

export async function takeShare(id: string): Promise<SharedPayload | null> {
  if (typeof caches === "undefined") return null
  const cache = await caches.open(SHARE_CACHE)
  const metaResponse = await cache.match(shareKey(id, "meta"))
  if (!metaResponse) return null
  const raw = (await metaResponse
    .json()
    .catch(() => null)) as Partial<ShareMeta> | null
  const filesMeta = Array.isArray(raw?.files) ? raw.files : []
  if (
    !raw ||
    typeof raw.createdAt !== "number" ||
    Date.now() - raw.createdAt > SHARE_TTL
  ) {
    await discardShare(cache, id, filesMeta.length)
    return null
  }
  const files: File[] = []
  try {
    for (let index = 0; index < filesMeta.length; index++) {
      const entry = filesMeta[index]
      const response = await cache.match(shareKey(id, `file/${index}`))
      if (!response) continue
      const blob = await response.blob()
      const name =
        typeof entry.name === "string" && entry.name.trim()
          ? entry.name
          : `shared-${index + 1}`
      const type =
        typeof entry.type === "string" && entry.type ? entry.type : blob.type
      files.push(new File([blob], name, { type }))
    }
  } finally {
    await discardShare(cache, id, filesMeta.length)
  }
  return {
    title: typeof raw.title === "string" ? raw.title : "",
    text: typeof raw.text === "string" ? raw.text : "",
    url: typeof raw.url === "string" ? raw.url : "",
    files
  }
}

export async function cleanupExpiredShares() {
  if (typeof caches === "undefined") return
  const cache = await caches.open(SHARE_CACHE)
  const keys = await cache.keys()
  const ids = new Set<string>()
  for (const request of keys) {
    const parts = new URL(request.url).pathname.split("/")
    if (parts[1] === "__dstag_share" && parts[2]) {
      ids.add(decodeURIComponent(parts[2]))
    }
  }
  for (const id of ids) {
    const metaResponse = await cache.match(shareKey(id, "meta"))
    if (!metaResponse) {
      await discardShare(cache, id, 0)
      continue
    }
    const meta = (await metaResponse
      .json()
      .catch(() => null)) as Partial<ShareMeta> | null
    const fileCount = Array.isArray(meta?.files) ? meta.files.length : 0
    if (
      !meta ||
      typeof meta.createdAt !== "number" ||
      Date.now() - meta.createdAt > SHARE_TTL
    ) {
      await discardShare(cache, id, fileCount)
    }
  }
}
