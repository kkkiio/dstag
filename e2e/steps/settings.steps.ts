import { When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor } from "../support/world.ts"

const requests = (name: string) =>
  actor(name).page.getByRole("checkbox", { name: "Enable DS router" })
const instruction = (name: string) =>
  actor(name).page.getByLabel("Channel prompt")
const progress = (name: string) =>
  actor(name).page.getByRole("radio", {
    name: /Show concise details in threads/
  })

async function openSettings(name: string) {
  await actor(name)
    .page.getByRole("button", {
      name: /^(Open #.+ settings|Channel settings)$/i
    })
    .click()
}
When("{word} opens Channel settings", openSettings)
When("{word} turns off DS requests", (name: string) => requests(name).uncheck())
When(
  "{word} sets the Channel instruction to {string}",
  (name: string, text: string) => instruction(name).fill(text)
)
When("{word} chooses to see progress in threads", (name: string) =>
  progress(name).check()
)
async function saveSettings(name: string) {
  await actor(name).button("Save settings").click()
  await expect(
    actor(name).page.getByRole("heading", { name: "Channel settings" })
  ).toBeHidden()
}
When("{word} saves the settings", saveSettings)
const inspect = (name: string) =>
  actor(name).page.getByRole("checkbox", { name: /^Inspect/ })
When("{word} enables Inspect for the Channel", async (name: string) => {
  await openSettings(name)
  await inspect(name).check()
  await saveSettings(name)
})
When("{word} turns off Inspect", (name: string) => inspect(name).uncheck())
Then("{word} sees the Tickets tab", (name: string) =>
  expect(actor(name).button("Tickets")).toBeVisible()
)
Then("{word} sees no Tickets tab", async (name: string) => {
  await expect(actor(name).composer).toBeVisible()
  await expect(actor(name).button("Tickets")).toHaveCount(0)
})
When("{word} cancels the changes", async (name: string) => {
  await actor(name).button("Cancel").click()
  await expect(
    actor(name).page.getByRole("heading", { name: "Channel settings" })
  ).toBeHidden()
})
Then("{word} sees that DS accepts requests", (name: string) =>
  expect(requests(name)).toBeChecked()
)
Then("{word} sees that DS requests are off", (name: string) =>
  expect(requests(name)).toBeChecked({ checked: false })
)
Then(
  "{word} sees the Channel instruction {string}",
  (name: string, text: string) => expect(instruction(name)).toHaveValue(text)
)
Then("{word} sees that progress details are hidden", (name: string) =>
  expect(actor(name).page.getByRole("radio", { name: /^Hidden/ })).toBeChecked()
)
Then("{word} sees that progress details are enabled", (name: string) =>
  expect(progress(name)).toBeChecked()
)
When(
  "{word} sets the Channel purpose to {string}",
  (name: string, text: string) =>
    actor(name).page.getByLabel("Channel purpose").fill(text)
)
const purpose = (name: string) =>
  actor(name).page.locator("header button[aria-expanded]")
Then(
  "{word} sees the Channel purpose {string}",
  async (name: string, text: string) => {
    await expect(purpose(name)).toHaveText(text)
    await expect(purpose(name)).toBeVisible()
  }
)
When("{word} expands the Channel purpose", (name: string) =>
  purpose(name).click()
)
Then("{word} can read the full Channel purpose", async (name: string) => {
  await expect(purpose(name)).toHaveAttribute("aria-expanded", "true")
  const text = purpose(name).locator("span")
  expect(
    await text.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth &&
        node.scrollHeight <= node.clientHeight
    )
  ).toBe(true)
})
Then("{word} sees no Channel purpose", async (name: string) => {
  await expect(actor(name).composer).toBeVisible()
  await expect(purpose(name)).toHaveCount(0)
})
