import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

const project = "dstag-test-" + randomUUID()
const env = {
  ...process.env,
  WEB_PORT: "0",
  POSTGRES_PASSWORD: randomUUID(),
  DS_PASSWORD: randomUUID(),
  DS_ROUTER_API_KEY: "",
  DS_WORKERS_FILE: "./deploy/workers.yaml"
}
function compose(...args) {
  return runCompose(args)
}

function runCompose(args, input) {
  return execFileSync(
    "docker",
    ["compose", "--env-file", "/dev/null", "-p", project, ...args],
    {
      env,
      encoding: "utf8",
      input,
      timeout: 150000,
      stdio: ["pipe", "pipe", "inherit"]
    }
  ).trim()
}

try {
  compose("up", "--no-build", "--wait", "--wait-timeout", "100")
  const base = "http://" + compose("port", "web", "8080")
  assert.match(await (await fetch(base)).text(), /<div id="root"/)
  compose("exec", "-T", "server", "dstag", "init")
  compose("exec", "-T", "server", "devin", "--version")
  const data = {
    code: 'store("answer", 6 * 7)',
    tools: [],
    globals: [],
    store: {}
  }
  const output = runCompose(
    ["exec", "-T", "server", "node", "router_agent/sandbox.mjs"],
    JSON.stringify({ data }) + "\n"
  )
  const [result] = JSON.parse(output)
  assert.equal(result.type, "done")
  assert.equal(result.ok, true)
  assert.deepEqual(JSON.parse(result.writes), [["answer", "42"]])
  const email = "alice@example.test"
  compose(
    "exec",
    "-T",
    "-e",
    "DS_PASSWORD",
    "-e",
    "DS_EMAIL=" + email,
    "server",
    "dstag",
    "add-user"
  )
  let cookie = ""
  async function api(path, data) {
    const response = await fetch(base + "/api/" + path, {
      method: data ? "POST" : "GET",
      headers: {
        cookie,
        origin: base,
        "content-type": "application/json",
        "sec-fetch-site": "same-origin"
      },
      body: JSON.stringify(data)
    })
    assert.equal(response.status, 200, path + " returned " + response.status)
    cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie
    return response.json()
  }
  await api("login", { email, password: env.DS_PASSWORD })
  const { id } = await api("channels", { name: "operations" })
  await api("channels/" + id + "/settings", {
    routerEnabled: false,
    showProgress: true
  })
  const path = "channels/" + id + "/messages"
  const root = await api(path, { content: "@ds check this deployment" })
  const thread = path + "?root=" + root.id
  await api(thread, { content: "Follow up" })
  for (let n = 0; n < 40; n++) {
    if (
      compose(
        "exec",
        "-T",
        "postgres",
        "psql",
        "-U",
        "dstag",
        "-Atc",
        "SELECT count(*) FROM triggers WHERE kind='source_event'"
      ) === "2"
    )
      break
    if (n === 39) throw Error("Chat events were not ingested")
    await sleep(500)
  }
  compose("restart", "server")
  compose(
    "up",
    "--no-build",
    "--wait",
    "--wait-timeout",
    "60",
    "--no-deps",
    "server"
  )
  const me = await api("me")
  assert.equal(me.channels[0].routerEnabled, false)
  assert.equal(me.channels[0].showProgress, true)
  assert.equal((await api(thread))[0].content, "Follow up")
  console.log("Container integration passed")
} catch (error) {
  console.error(compose("logs", "--tail", "25", "server", "migrate", "web"))
  throw error
} finally {
  compose("down", "-v", "--remove-orphans")
}
