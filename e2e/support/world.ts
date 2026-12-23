import {
  After,
  AfterAll,
  Before,
  setDefaultTimeout,
  setWorldConstructor,
  world,
  Status,
  World
} from "@cucumber/cucumber"
import { moonDarkMain } from "../infrastructure/moondark.ts"
import { finishLive } from "../infrastructure/live.ts"
import { start } from "../infrastructure/environment.ts"
import { Member } from "../drivers/member.ts"

setDefaultTimeout(20000)
const resources = new AsyncDisposableStack()
type Environment = Awaited<ReturnType<typeof start>>
const environments = new Map<string, Environment>()

Before({ timeout: 120000 }, async function (this: Workspace, { pickle }) {
  const tags = new Set(pickle.tags.map((tag) => tag.name))
  if (tags.has("@live") !== (this.parameters.live === true))
    throw Error("Run live scenarios only with the live profile")
  if (tags.has("@live") && tags.has("@worker")) this.revision = moonDarkMain()
  const command = tags.has("@live")
    ? tags.has("@worker")
      ? "worker"
      : "servant"
    : tags.has("@agents")
      ? "bdd"
      : "server"
  const routerName = tags.has("@rc1") ? "rc1" : "ds"
  const key = command + ":" + routerName
  let environment = environments.get(key)
  if (!environment) {
    environment = await start(resources, command, routerName)
    environments.set(key, environment)
  }
  this.environment = environment
})
AfterAll({ timeout: 30000 }, () => resources.disposeAsync())

export class Workspace extends World {
  environment!: Environment
  revision!: ReturnType<typeof moonDarkMain>
  report = ""
  request = ""
  members = new Map<string, Member>()
  get db() {
    return this.environment.db
  }

  async visit(name: string) {
    const { environment } = this
    const account = environment.account(name)
    const page = await environment.browser.newPage()
    page.setDefaultTimeout(6000)
    const member = new Member(page, account)
    this.members.set(name, member)
    await page.goto(environment.url)
    return member
  }

  member(name: string) {
    const member = this.members.get(name)
    if (!member) throw Error(name + " has not visited the workspace")
    return member
  }
}
setWorldConstructor(Workspace)
After(async function (this: Workspace) {
  await Promise.all(
    [...this.members.values()].map((member) => member.page.context().close())
  )
})

export const workspace = world as Workspace
export const actor = (name: string) => workspace.member(name)

After(
  { tags: "@live", timeout: 90000 },
  async function (this: Workspace, { result }) {
    if (this.environment)
      await finishLive(
        this.db,
        result?.status === Status.PASSED,
        !!this.revision
      )
  }
)
