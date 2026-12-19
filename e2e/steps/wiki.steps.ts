import { Given, When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor, workspace } from "../support/world.ts"
import { maintainedWikiFile } from "../infrastructure/wiki.ts"

Given(
  "DS maintains the wiki file {string} in the Channel {string}",
  (name: string, channel: string) =>
    maintainedWikiFile(workspace.db, channel, name)
)
When("{word} opens Wiki", (name: string) => actor(name).button("Wiki").click())
Then("{word} sees the Wiki tab", (name: string) =>
  expect(actor(name).button("Wiki")).toBeVisible()
)
Then("{word} sees no Wiki tab", async (name: string) => {
  await expect(actor(name).composer).toBeVisible()
  await expect(actor(name).button("Wiki")).toHaveCount(0)
})
const fileButton = (name: string, file: string) =>
  actor(name).page.getByRole("button", { name: file })
Then("{word} sees the Wiki file {string}", (name: string, file: string) =>
  expect(fileButton(name, file)).toBeVisible()
)
When("{word} opens the Wiki file {string}", (name: string, file: string) =>
  fileButton(name, file).click()
)
const panel = (name: string) =>
  actor(name).page.getByRole("complementary").filter({ hasText: "Updated" })
Then("{word} sees the wiki note {string}", (name: string, text: string) =>
  expect(panel(name).getByText(text)).toBeVisible()
)
Then("{word} can only read the Wiki", async (name: string) => {
  await expect(
    actor(name).page.getByText("Read only", { exact: true })
  ).toBeVisible()
  await expect(panel(name).getByRole("textbox")).toHaveCount(0)
  await expect(panel(name).getByTitle("Close file")).toBeVisible()
})

When(
  /^([A-Za-z]+) turns (on|off) Wiki$/,
  async (name: string, value: string) => {
    const toggle = actor(name).page.getByRole("checkbox", { name: /^Wiki/ })
    await toggle.click()
    await expect(toggle).toBeChecked({ checked: value === "on" })
  }
)
Then("{word} sees the empty Wiki", (name: string) =>
  expect(
    actor(name).page.getByRole("heading", { name: "The index is empty" })
  ).toBeVisible()
)
