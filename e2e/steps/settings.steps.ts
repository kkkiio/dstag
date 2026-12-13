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

When("{word} opens Channel settings", async (name: string) => {
  await expect(actor(name).composer).toBeVisible()
  await actor(name)
    .page.getByRole("button", {
      name: /^(Open #.+ settings|Channel settings)$/i
    })
    .click()
})
When("{word} turns off DS requests", (name: string) => requests(name).uncheck())
When(
  "{word} sets the Channel instruction to {string}",
  (name: string, text: string) => instruction(name).fill(text)
)
When("{word} chooses to see progress in threads", (name: string) =>
  progress(name).check()
)
When("{word} saves the settings", async (name: string) => {
  await actor(name).button("Save settings").click()
  await expect(instruction(name)).toBeHidden()
})
When("{word} cancels the changes", async (name: string) => {
  await actor(name).button("Cancel").click()
  await expect(instruction(name)).toBeHidden()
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
