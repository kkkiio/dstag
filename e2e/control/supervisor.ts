import { execFileSync } from "node:child_process"
import { rmSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { once } from "node:events"
import { Member } from "../drivers/member.ts"
import { start } from "../infrastructure/environment.ts"
import { maintainedWikiFile } from "../infrastructure/wiki.ts"
import { parse, type Args } from "./args.ts"
import { state } from "./state.ts"
import { browser, chat } from "./browser.ts"

const resources = new AsyncDisposableStack()
const run = process.argv[2]
async function main() {
  if (!process.send || !/^\/tmp\/dstag-control-[a-zA-Z0-9]+$/.test(run))
    throw Error("Use control-dstag launch")
  const launch = parse(process.argv.slice(3))
  const mode = launch.mode ?? "bdd"
  if (
    mode !== "bdd" &&
    mode !== "server" &&
    mode !== "servant" &&
    mode !== "router"
  )
    throw Error("Invalid --mode")
  const fixture = launch.fixture ?? (mode === "bdd" ? "reviewer" : "general")
  if (
    !["signin", "general", "reviewer", "wiki"].includes(fixture) ||
    (fixture === "reviewer" && mode !== "bdd")
  )
    throw Error("Invalid fixture for " + mode)
  const env = await start(resources, mode, "ds", launch.headed)
  const page = await env.browser.newPage()
  page.setDefaultTimeout(10000)
  const member = new Member(page, env.account("Alice"))
  await page.goto(env.url)
  if (fixture !== "signin") {
    await member.login()
    await member.create("general")
    if (fixture === "wiki")
      await maintainedWikiFile(env.db, "general", "redirect.md")
    if (fixture === "reviewer") {
      await member.button("Open #general settings").click()
      await page.getByRole("tab", { name: "Workers" }).click()
      await member.button("Add worker").click()
      await page
        .getByRole("combobox", { name: "Worker" })
        .selectOption("reviewer")
      await member.button("Save worker").click()
      await page
        .getByRole("group", { name: "reviewer", exact: true })
        .getByRole("checkbox")
        .waitFor()
      await page.getByRole("button", { name: /^Back to #/ }).click()
      await member.inChat("general")
    }
  }
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: import.meta.dirname,
    encoding: "utf8"
  }).trim()
  async function doctor() {
    const status = await page.request.get(new URL("/api/me", env.url).href, {
      timeout: 5000
    })
    const web = await fetch(env.url, { signal: AbortSignal.timeout(5000) })
    if (
      !web.ok ||
      ![200, 401].includes(status.status()) ||
      !env.browser.isConnected() ||
      page.isClosed()
    )
      throw Error("Run unhealthy")
    const signedIn = status.ok()
    await status.dispose()
    return {
      run,
      mode,
      fixture,
      revision,
      url: env.url,
      page: page.url(),
      signedIn
    }
  }
  async function activeChannel() {
    const match = new URL(page.url()).pathname.match(/^\/channels\/(\d+)/)
    if (match) return match[1]
    const response = await page.request.get(new URL("/api/me", env.url).href)
    try {
      const first = (await response.json()).channels?.[0]
      if (!first) throw Error("Open a Channel first")
      return String(first.id)
    } finally {
      await response.dispose()
    }
  }
  async function execute(a: Args, cwd: string) {
    if (a.command === "doctor") return doctor()
    if (a.command === "browser") return browser(member, env.url, a, cwd, run)
    if (a.command === "agent" && a.action === "state")
      return state(env.db, await activeChannel())
    if (a.command === "agent" || a.command === "chat") return chat(member, a)
    if (a.command === "api" || a.command === "transcript") {
      const transcript = a.command === "transcript"
      const method = transcript ? "GET" : a.action
      if (method !== "GET" && method !== "POST")
        throw Error("Expected GET or POST")
      const path = transcript
        ? "/api/channels/:channel/messages" +
          (a.root ? "?root=" + encodeURIComponent(a.root) : "")
        : a.rest[0]
      if (!path?.startsWith("/api/")) throw Error("Expected /api/ path")
      const channel = path.includes(":channel") ? await activeChannel() : ""
      const url = new URL(path.replace(":channel", channel ?? ""), env.url)
      if (
        url.origin !== new URL(env.url).origin ||
        !url.pathname.startsWith("/api/")
      )
        throw Error("Invalid API path")
      const response = await page.request.fetch(url.href, {
        method,
        maxRedirects: 0,
        data: a.data ? JSON.parse(a.data) : undefined
      })
      try {
        const text = await response.text()
        if (!response.ok()) throw Error(response.status() + " " + text)
        return text ? JSON.parse(text) : null
      } finally {
        await response.dispose()
      }
    }
    throw Error("Unknown command. See --help.")
  }
  let busy = false
  const socket = createServer(async (req, res) => {
    const send = (payload: unknown) => res.end(JSON.stringify(payload))
    if (busy) {
      send({ error: "Run is busy" })
      return
    }
    busy = true
    try {
      let body = ""
      req.setEncoding("utf8")
      for await (const chunk of req) body += chunk
      const { args, cwd } = JSON.parse(body)
      const a = parse(args)
      if (a.command === "stop") {
        socket.close()
        await resources.disposeAsync()
        if (a.purge) rmSync(run, { recursive: true, force: true })
        send({ result: { stopped: run } })
      } else send({ result: await execute(a, cwd) })
    } catch (error) {
      send({ error: (error as Error).message })
    } finally {
      busy = false
    }
  })
  socket.listen(join(run, "control.sock"))
  await once(socket, "listening")
  const shutdown = async () => {
    socket.close()
    await resources.disposeAsync()
  }
  process.once("SIGTERM", shutdown)
  process.once("SIGINT", shutdown)
  process.send!(await doctor())
}
main().catch(async (error) => {
  console.error(error)
  await resources.disposeAsync()
  process.exit(1)
})
