import { Then } from "@cucumber/cucumber"
import { expect, errors } from "@playwright/test"
import { actor } from "../support/world.ts"

const reply = (name: string, label = "DS") => {
  const member = actor(name)
  return member.thread
    .getByRole("article")
    .filter({ has: member.page.getByText(label, { exact: true }) })
    .first()
    .locator("p")
}
Then(
  "{word} reads a reply from {word} in the thread",
  (name: string, label: string) =>
    expect(reply(name, label)).toHaveText(/\S/, { timeout: 15000 })
)
Then(
  "{word} reads a reply from DS starting with {string}",
  async (name: string, prefix: string) => {
    await expect(reply(name)).toBeVisible({ timeout: 15000 })
    expect((await reply(name).innerText()).startsWith(prefix)).toBe(true)
  }
)
Then("{word} sees no agent details in the thread", (name: string) =>
  expect(actor(name).thread.getByLabel("Agent details")).toHaveCount(0)
)
Then("{word} sees a completion update in the thread", (name: string) =>
  expect(actor(name).thread.getByLabel("Agent details")).toContainText(
    /finished this turn|forwarded the request/i,
    { timeout: 15000 }
  )
)
Then("{word} sees a Ticket for the deployment", (name: string) =>
  expect(
    actor(name)
      .page.getByRole("button", { name: /deploy/i })
      .first()
  ).toBeVisible({ timeout: 15000 })
)
Then("{word} receives no reply", async (name: string) => {
  const thread = actor(name).thread
  const empty = thread.getByText("No replies yet.", { exact: true })
  await expect(empty).toBeVisible()
  try {
    await empty.waitFor({ state: "hidden", timeout: 6000 })
    throw Error("The thread did not stay empty")
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error
  }
  await expect(thread.getByRole("article")).toHaveCount(1)
})

Then(
  "{word} sees that DS handled {string}",
  async (name: string, text: string) => {
    await expect(
      actor(name)
        .post(text)
        .getByRole("img", { name: "DS handled this message" })
    ).toBeVisible({ timeout: 9000 })
  }
)
