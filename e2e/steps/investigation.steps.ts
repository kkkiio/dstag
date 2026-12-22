import { repository } from "../infrastructure/moondark.ts"
import { Then, When } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor, workspace } from "../support/world.ts"

const worker = { timeout: 600000 }
const router = { timeout: 120000 }
function replies(name: string) {
  const member = actor(name)
  return member.thread
    .getByRole("article")
    .filter({
      has: member.page.getByText("DS", { exact: true })
    })
    .locator(".ds-md")
}
Then(
  "{word} reads a DS answer containing {string}",
  router,
  async (name: string, text: string) => {
    await expect(replies(name)).toHaveText([new RegExp(text, "i")], {
      timeout: 110000
    })
  }
)

async function openRequest(name: string) {
  await actor(name).post(workspace.request).getByTitle("Open thread").click()
}
When(
  "{word} asks DS to investigate MySQL support on MoonDark's latest main without making changes",
  async (name: string) => {
    const { sha } = workspace.revision
    workspace.request = `@ds Please investigate ${repository} at main as of ${sha}. Can we connect to MySQL using a built-in MoonDark database driver? What MySQL migration support is there? If we need a new adapter, we'll discuss the plan next. Read only, no edits, builds, code execution or pull requests. In English, include the short commit ID, two short verdicts (Driver: yes/no and Migrations: yes/no), and repo-relative file paths for the workspace and migration evidence.`
    await actor(name).send(workspace.request)
    await openRequest(name)
  }
)
When("{word} opens the investigation thread", openRequest)

async function readReport(name: string, count: number) {
  const messages = replies(name)
  await expect(messages).toHaveCount(count, { timeout: 585000 })
  await expect(messages.first()).toHaveText(/\S/)
  const text = await messages.last().innerText()
  expect(text).not.toEqual(workspace.report)
  workspace.report = text
  return text
}

function expectCitation(text: string, paths: string[]) {
  expect(
    paths.filter((path) => text.includes(path)),
    `Expected a citation from ${paths.join(", ")}`
  ).not.toHaveLength(0)
}

Then(
  "{word} receives an acknowledgement and a sourced assessment of MySQL connectivity and migrations",
  worker,
  async (name: string) => {
    const { sha, migrations } = workspace.revision
    const report = await readReport(name, 2)
    expect(report.toLowerCase()).toContain(sha.slice(0, 7))
    const summary = report.replace(/[*_`#|:–—-]+/g, " ")
    expect(summary).toMatch(/\bdriver\b\s+no\b/i)
    expect(summary).toMatch(/\bmigrations?\b\s+yes\b/i)
    expect(report).toContain("moon.work")
    expectCitation(report, migrations)
  }
)
Then(
  "{word} reads the MySQL C FFI plan with source references in the same thread",
  worker,
  async (name: string) => {
    const { contracts, adapters } = workspace.revision
    const report = await readReport(name, 3)
    expectCitation(report, contracts)
    expectCitation(report, adapters)
    expect(report).toMatch(/\b(Driver|Connector|ConnExecutor|Conn|Stmt)\b/)
    expect(report).toMatch(
      /libmysqlclient|mysql[_/]|mysql client|mariadb|connector\/c/i
    )
    expect(report).toMatch(
      /cleanup|life[ -]?time|ownership|free|release|clos(e|ing)|defer/i
    )
    expect(report).toMatch(/transaction|rollback|commit/i)
    expect(report).toMatch(/\btests?\b|testing|testcontainers/i)
  }
)
Then("{word} reads the same report from DS", async (name: string) => {
  await expect(replies(name).last()).toHaveText(workspace.report, {
    timeout: 15000
  })
})
Then(
  "{word} reads a stop confirmation from DS",
  router,
  async (name: string) => {
    await expect(replies(name)).toHaveCount(4, { timeout: 110000 })
    await expect(replies(name).last()).toHaveText(
      /stopp?ed|cancelled|canceled|halted|closed|ended|no further work/i
    )
  }
)
