import { When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor } from "../support/world.ts"

const requests = (name: string) =>
  actor(name).page.getByRole("checkbox", { name: "Enable DS servant" })
const tab = (name: string, label: string) =>
  actor(name).page.getByRole("tab", { name: label }).click()
async function draftInstruction(name: string, text: string) {
  await tab(name, "Servant")
  await actor(name).button("Edit Channel prompt").click()
  await actor(name)
    .page.getByRole("textbox", { name: "Channel prompt" })
    .fill(text)
}
When("{word} drafts the Channel instruction {string}", draftInstruction)
async function saveText(name: string, label: string) {
  await actor(name)
    .button("Save " + label)
    .click()
  await expect(actor(name).button("Edit " + label)).toBeVisible()
}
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
When("{word} turns off DS requests", async (name: string) => {
  await tab(name, "Servant")
  await requests(name).click()
  await expect(requests(name)).not.toBeChecked()
})
When(
  "{word} sets the Channel instruction to {string}",
  async (name: string, text: string) => {
    await draftInstruction(name, text)
    await saveText(name, "Channel prompt")
  }
)
When("{word} chooses to see progress in threads", async (name: string) => {
  await tab(name, "Servant")
  await progress(name).click()
  await expect(progress(name)).toBeChecked()
})
async function back(name: string) {
  await actor(name)
    .page.getByRole("button", { name: /^Back to #/ })
    .click()
  await expect(
    actor(name).page.getByRole("heading", { name: "Channel settings" })
  ).toBeHidden()
}
When("{word} returns to Chat from settings", back)
const inspect = (name: string) =>
  actor(name).page.getByRole("checkbox", { name: /^Inspect/ })
When("{word} enables Inspect for the Channel", async (name: string) => {
  await openSettings(name)
  await inspect(name).click()
  await expect(inspect(name)).toBeChecked()
  await back(name)
})
When("{word} turns off Inspect", async (name: string) => {
  await inspect(name).click()
  await expect(inspect(name)).not.toBeChecked()
})
Then("{word} sees the Tickets tab", (name: string) =>
  expect(actor(name).button("Tickets")).toBeVisible()
)
Then("{word} sees no Tickets tab", async (name: string) => {
  await expect(actor(name).composer).toBeVisible()
  await expect(actor(name).button("Tickets")).toHaveCount(0)
})
When("{word} cancels the changes", async (name: string) => {
  await actor(name).button("Cancel").click()
  await expect(actor(name).button("Edit Channel prompt")).toBeVisible()
  await back(name)
})
Then("{word} sees that DS accepts requests", async (name: string) => {
  await tab(name, "Servant")
  await expect(requests(name)).toBeChecked()
})
Then("{word} sees that DS requests are off", async (name: string) => {
  await tab(name, "Servant")
  await expect(requests(name)).not.toBeChecked()
})
Then(
  "{word} sees the Channel instruction {string}",
  async (name: string, text: string) => {
    await tab(name, "Servant")
    await actor(name).button("Edit Channel prompt").click()
    await expect(
      actor(name).page.getByRole("textbox", { name: "Channel prompt" })
    ).toHaveValue(text)
    await actor(name).button("Cancel").click()
  }
)
Then("{word} sees that progress details are hidden", (name: string) =>
  expect(actor(name).page.getByRole("radio", { name: /^Hidden/ })).toBeChecked()
)
Then("{word} sees that progress details are enabled", (name: string) =>
  expect(progress(name)).toBeChecked()
)
When(
  "{word} sets the Channel purpose to {string}",
  async (name: string, text: string) => {
    await tab(name, "General")
    await actor(name).button("Edit Channel purpose").click()
    await actor(name)
      .page.getByRole("textbox", { name: "Channel purpose" })
      .fill(text)
    await saveText(name, "Channel purpose")
  }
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

Then(
  "{word} can continue editing the instruction {string}",
  async (name: string, text: string) => {
    await tab(name, "Servant")
    await expect(
      actor(name).page.getByRole("textbox", { name: "Channel prompt" })
    ).toHaveValue(text)
  }
)

const worker = (name: string, label: string) =>
  actor(name).page.getByRole("group", { name: label, exact: true })
When(
  "{word} describes {string} as {string}",
  async (name: string, label: string, text: string) => {
    await tab(name, "Workers")
    const panel = worker(name, label)
    await panel.getByRole("button", { name: "Edit Description" }).click()
    await panel.getByRole("textbox", { name: "Description" }).fill(text)
    await panel.getByRole("button", { name: "Save Description" }).click()
    await expect(panel.getByText(text, { exact: true })).toBeVisible()
  }
)
When("{word} disables {string}", async (name: string, label: string) => {
  const toggle = worker(name, label).getByRole("checkbox")
  await toggle.click()
  await expect(toggle).not.toBeChecked()
})
Then(
  "{word} sees {string} disabled with the description {string}",
  async (name: string, label: string, text: string) => {
    await tab(name, "Workers")
    const panel = worker(name, label)
    await expect(panel.getByRole("checkbox")).not.toBeChecked()
    await expect(panel.getByText(text, { exact: true })).toBeVisible()
  }
)

When(
  "{word} adds {string} as a disabled MCP server",
  async (name: string, server: string) => {
    await tab(name, "MCP")
    const { page } = actor(name)
    await page.getByRole("button", { name: "Add server" }).click()
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(server)
    await page
      .getByRole("checkbox", { name: /Enable for this Channel/ })
      .uncheck()
    await page.getByRole("button", { name: "Save server" }).click()
    await expect(
      page.getByRole("button", { name: "Edit " + server })
    ).toBeVisible()
  }
)
Then(
  "{word} sees {string} disabled in MCP settings",
  async (name: string, server: string) => {
    await tab(name, "MCP")
    const panel = actor(name).page.getByRole("tabpanel", { name: "MCP" })
    await expect(panel.getByText(server, { exact: true })).toBeVisible()
    await expect(panel.getByText("Disabled", { exact: true })).toBeVisible()
  }
)
When(
  "{word} removes the MCP server {string}",
  async (name: string, server: string) => {
    const { page } = actor(name)
    await page.getByRole("button", { name: "Edit " + server }).click()
    await page.getByRole("button", { name: "Remove", exact: true }).click()
    await page.getByRole("button", { name: "Confirm removal" }).click()
  }
)
Then("{word} sees no connected MCP servers", async (name: string) => {
  await expect(
    actor(name).page.getByText("No servers connected.")
  ).toBeVisible()
})

When("{word} adds the worker {string}", async (name: string, label: string) => {
  await tab(name, "Workers")
  const { page } = actor(name)
  await page.getByRole("button", { name: "Add worker" }).click()
  await page.getByRole("combobox", { name: "Worker" }).selectOption(label)
  await page.getByRole("button", { name: "Save worker" }).click()
  await expect(worker(name, label).getByRole("checkbox")).toBeChecked()
})
When(
  "{word} removes the worker {string}",
  async (name: string, label: string) => {
    const panel = worker(name, label)
    await panel.getByRole("button", { name: "Remove worker" }).click()
    await panel.getByRole("button", { name: "Confirm removal" }).click()
    await expect(panel).toHaveCount(0)
  }
)
Then("{word} sees no workers in the Channel", async (name: string) => {
  await tab(name, "Workers")
  await expect(actor(name).page.getByText("No workers added.")).toBeVisible()
})
