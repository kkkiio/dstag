const SHELL_CACHE = "dstag-shell-v1"
const SHARE_CACHE = "dstag-share-target-v1"
const SHARE_PREFIX = "/__dstag_share/"

function shareKey(id, name) {
  return new URL(
    `${SHARE_PREFIX}${encodeURIComponent(id)}/${name}`,
    self.location.origin
  ).href
}

function redirect(path) {
  return Response.redirect(new URL(path, self.location.origin).href, 303)
}

function field(value) {
  return typeof value === "string" ? value : ""
}

function fileName(file, index) {
  const name = typeof file.name === "string" ? file.name.trim() : ""
  if (name) return name
  const extension =
    {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
      "image/gif": "gif"
    }[file.type] || "bin"
  return `shared-${index + 1}.${extension}`
}

async function handleShare(request) {
  try {
    const form = await request.formData()
    const title = field(form.get("title"))
    const text = field(form.get("text"))
    const url = field(form.get("url"))
    const files = form.getAll("images").filter((value) => value instanceof File)
    if (!files.length && !title && !text && !url) {
      return redirect("/share?error=empty")
    }
    const id = crypto.randomUUID()
    const cache = await caches.open(SHARE_CACHE)
    const meta = {
      title,
      text,
      url,
      createdAt: Date.now(),
      files: files.map((file, index) => ({
        name: fileName(file, index),
        type: file.type || "application/octet-stream",
        size: file.size
      }))
    }
    await cache.put(
      shareKey(id, "meta"),
      new Response(JSON.stringify(meta), {
        headers: { "Content-Type": "application/json" }
      })
    )
    for (let index = 0; index < files.length; index++) {
      const file = files[index]
      await cache.put(
        shareKey(id, `file/${index}`),
        new Response(file, {
          headers: {
            "Content-Type": file.type || "application/octet-stream"
          }
        })
      )
    }
    return redirect(`/share?id=${encodeURIComponent(id)}`)
  } catch {
    return redirect("/share?error=invalid")
  }
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE)
  try {
    const response = await fetch(request)
    if (response.ok) await cache.put("/", response.clone())
    return response
  } catch {
    return (await cache.match("/")) || Response.error()
  }
}

async function cacheFirstAsset(request) {
  const cache = await caches.open(SHELL_CACHE)
  const cached = await cache.match(request)
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok && response.type === "basic") {
    await cache.put(request, response.clone())
  }
  return response
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.add("/"))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith("dstag-") &&
                key !== SHELL_CACHE &&
                key !== SHARE_CACHE
            )
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener("fetch", (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (
    request.method === "POST" &&
    url.origin === self.location.origin &&
    url.pathname === "/share"
  ) {
    event.respondWith(handleShare(request))
    return
  }
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/")
  ) {
    return
  }
  if (url.pathname === "/sw.js" || url.pathname === "/manifest.webmanifest") {
    return
  }
  if (request.mode === "navigate" || url.pathname === "/share") {
    event.respondWith(networkFirstNavigation(request))
    return
  }
  event.respondWith(cacheFirstAsset(request))
})
