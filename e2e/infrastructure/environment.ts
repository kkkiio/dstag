import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { PostgreSqlContainer } from "@testcontainers/postgresql"
import { chromium } from "@playwright/test"
import { preview } from "vite"

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1")
  await once(socket, "listening")
  const address = socket.address()
  socket.close()
  if (!address || typeof address === "string")
    throw Error("Missing TCP address")
  return address.port
}

export async function start(
  resources: AsyncDisposableStack,
  mode: "server" | "bdd" | "router" | "cloud",
  routerName = "ds",
  headed = false
) {
  const live = mode === "router" || mode === "cloud"
  const key = process.env.DS_ROUTER_API_KEY || process.env.DEEPSEEK_API_KEY
  if (live && !key?.trim())
    throw Error("Set DS_ROUTER_API_KEY or DEEPSEEK_API_KEY for live tests")
  if (mode === "cloud") {
    const help = execFileSync("devin", ["acp", "--help"], {
      encoding: "utf8",
      timeout: 10000
    })
    if (!help.includes("--cloud"))
      throw Error("Devin CLI must support acp --cloud")
  }
  const command = mode === "bdd" ? "bdd" : "server"
  const db = await new PostgreSqlContainer("paradedb/paradedb:0.28.1-pg16")
    .withPassword(randomUUID())
    .start()
  resources.defer(async () => {
    await db.stop()
  })
  const port = await freePort()
  const target = `http://127.0.0.1:${port}`
  const filesRoot = mkdtempSync(join(tmpdir(), "dstag-files-"))
  resources.defer(() => {
    rmSync(filesRoot, { recursive: true, force: true })
  })
  const env = {
    ...process.env,
    DATABASE_URL: db.getConnectionUri() + "?sslmode=disable",
    DS_ROUTER_NAME: routerName,
    DS_FILES_ROOT: filesRoot,
    DS_LOCAL_HTTP: "1",
    DS_ROUTER_API_KEY: live ? key : "",
    DS_WORKERS_FILE:
      mode === "cloud"
        ? resolve(import.meta.dirname, "../live/workers.yaml")
        : mode === "bdd"
          ? resolve(import.meta.dirname, "mcp.yaml")
          : "",
    DS_PORT: String(port)
  }
  const cwd = resolve(import.meta.dirname, "../../server")
  const {
    artifacts_path: [binary]
  } = JSON.parse(
    execFileSync(
      "moon",
      ["run", `cmd/${command}`, "--build-only", "--target", "native"],
      {
        cwd,
        encoding: "utf8"
      }
    )
  )
  function run(command: string, vars = {}) {
    execFileSync(binary, [command], {
      cwd,
      env: { ...env, ...vars },
      timeout: 15000
    })
  }
  run("init")
  const api = spawn(binary, [], { cwd, env, stdio: "inherit" })
  resources.defer(async () => {
    if (api.exitCode === null && api.signalCode === null) {
      const done = once(api, "exit")
      api.kill()
      await done
    }
  })
  for (let attempt = 0; ; attempt++) {
    if (api.exitCode !== null || attempt === 100)
      throw Error("MoonBit API failed to start")
    const response = await fetch(target + "/api/me").catch(() => undefined)
    if (response?.status === 401) break
    await delay(100)
  }
  const web = await preview({
    root: resolve(import.meta.dirname, "../../web"),
    configFile: false,
    preview: { host: "127.0.0.1", port: 0, proxy: { "/api": target } }
  })
  resources.defer(() => web.close())
  const browser = await chromium.launch({ headless: !headed })
  resources.defer(() => browser.close())
  return {
    db,
    browser,
    url: web.resolvedUrls!.local[0],
    account(name: string) {
      const email = randomUUID() + "@example.test"
      const password = randomUUID()
      run("add-user", { DS_NAME: name, DS_EMAIL: email, DS_PASSWORD: password })
      return { email, password }
    }
  }
}
