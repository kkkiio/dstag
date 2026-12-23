import { fork } from "node:child_process"
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync
} from "node:fs"
import { request } from "node:http"
import { join, resolve } from "node:path"
import { parse, type Args } from "./args.ts"

const help = `control-dstag — drive an isolated DS Chat workspace

  launch [--mode bdd|server|servant|router] [--fixture reviewer|general|wiki|signin] [--headed]
  doctor                         check Web, API, browser and run identity
  stop [--purge]                  dispose services and optionally delete run logs
  browser open|reload|login
  browser click|hover|wait|count|fill|select|check|uncheck <target>
    --role ROLE [--name NAME] | --text TEXT | --title TITLE | --placeholder TEXT
    [--exact] [--post TEXT | --thread | --region NAME] [--value TEXT] [--timeout MS]
    wait [--hidden]    count [--expect N]    press --key KEY
  browser viewport --value WIDTHxHEIGHT
  browser upload --path FILE [--thread]
  browser snapshot [--path FILE] | screenshot [--path FILE] [--full-page]
  chat send|thread|reply --text TEXT
  agent prompt --text TEXT       mention DS and open the thread
  agent state                     show session history and activity counts
  transcript [--root ID]         read messages in the active Channel or thread
  api GET|POST /api/PATH [--data JSON]   :channel expands to the active Channel ID

Use --json and --run DIR or DSTAG_CONTROL_RUN for parallel runs. Defaults to the latest launch.
bdd is deterministic. servant uses live credentials and may incur charges. See e2e/control/README.md.`
const latest = resolve(import.meta.dirname, "../../.local/control/latest")
function print(args: Args, result: unknown) {
  console.log(
    args.json
      ? JSON.stringify(result)
      : typeof result === "string"
        ? result
        : JSON.stringify(result, null, 2)
  )
}

async function launch(args: Args) {
  if (args.run)
    throw Error(
      "launch creates a fresh run. Pass --run to subsequent commands."
    )
  const run = mkdtempSync("/tmp/dstag-control-")
  const log = openSync(join(run, "run.log"), "a", 0o600)
  const child = fork(
    join(import.meta.dirname, "supervisor.ts"),
    [run, ...process.argv.slice(2)],
    {
      detached: true,
      stdio: ["ignore", log, log, "ipc"]
    }
  )
  closeSync(log)
  const result = await new Promise<unknown>((ok, fail) => {
    const timer = setTimeout(() => {
      child.kill()
      fail(Error("Launch timed out. See " + run + "/run.log"))
    }, 120000)
    child.once("error", fail)
    child.once("exit", () => {
      clearTimeout(timer)
      fail(Error("Launch failed. See " + run + "/run.log"))
    })
    child.once("message", (message) => {
      clearTimeout(timer)
      ok(message)
    })
  })
  child.disconnect()
  child.unref()
  mkdirSync(resolve(latest, ".."), { recursive: true })
  writeFileSync(latest, run)
  return result
}

async function main() {
  const args = parse(process.argv.slice(2))
  if (args.help || !args.command) return console.log(help)
  if (args.command === "launch") return print(args, await launch(args))
  const run =
    args.run ||
    process.env.DSTAG_CONTROL_RUN ||
    readFileSync(latest, "utf8").trim()
  if (!/^\/tmp\/dstag-control-[a-zA-Z0-9]+$/.test(run))
    throw Error("Invalid run directory")
  const response = await new Promise<string>((ok, fail) => {
    const req = request(
      { socketPath: join(run, "control.sock"), method: "POST", agent: false },
      (res) => {
        let body = ""
        res
          .setEncoding("utf8")
          .on("data", (s) => (body += s))
          .on("end", () => ok(body))
        res.on("error", fail)
      }
    )
    req.on("error", fail)
    req.end(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }))
  })
  const { result, error } = JSON.parse(response)
  if (error) throw Error(error)
  print(args, result)
}
main().catch((error) => {
  const message =
    error.code === "ENOENT" || error.code === "ECONNREFUSED"
      ? "No active run found. Use control-dstag launch or check --run."
      : error.message
  console.error(
    process.argv.includes("--json")
      ? JSON.stringify({ error: message })
      : message
  )
  process.exitCode = 1
})
