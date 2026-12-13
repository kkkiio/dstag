import {
  After,
  AfterAll,
  BeforeAll,
  setDefaultTimeout,
  setWorldConstructor,
  world,
  World
} from "@cucumber/cucumber"
import { start } from "../infrastructure/environment.ts"
import { Member } from "../drivers/member.ts"

setDefaultTimeout(20000)
const resources = new AsyncDisposableStack()
let environment: Awaited<ReturnType<typeof start>>

BeforeAll({ timeout: 120000 }, async function () {
  environment = await start(resources)
})
AfterAll({ timeout: 30000 }, () => resources.disposeAsync())

export class Workspace extends World {
  members = new Map<string, Member>()
  get db() {
    return environment.db
  }

  async visit(name: string) {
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
