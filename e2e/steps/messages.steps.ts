import { When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor } from "../support/world.ts"

When("{word} posts {string}", (name: string, text: string) =>
  actor(name).send(text)
)
When("{word} drafts {string}", (name: string, text: string) =>
  actor(name).composer.fill(text)
)
Then("{word}'s draft is {string}", (name: string, text: string) =>
  expect(actor(name).composer).toHaveValue(text)
)
Then("{word} sees an empty conversation", (name: string) =>
  expect(actor(name).page.getByText("Start the conversation.")).toBeVisible()
)
Then(
  "{word} sees {word}'s message {string}",
  async (name: string, author: string, text: string) => {
    const post = actor(name).post(text)
    await expect(post.getByText(author, { exact: true })).toBeVisible({
      timeout: 9000
    })
    await expect(post.locator("p")).toHaveText(text)
  }
)
When("{word} searches for {string}", async (name: string, text: string) => {
  const input = actor(name).page.getByRole("searchbox")
  await input.fill(text)
  await input.press("Enter")
})
Then("{word} sees search results", (name: string) =>
  expect(
    actor(name).page.getByRole("region", { name: "Search results" })
  ).toBeVisible()
)
When("{word} closes the search results", (name: string) =>
  actor(name).button("Close search").click()
)
Then("{word} does not see {string} in Chat", (name: string, text: string) =>
  expect(actor(name).post(text)).toHaveCount(0)
)
When("{word} opens the thread for {string}", (name: string, text: string) =>
  actor(name).post(text).getByTitle("Open thread").click()
)
When("{word} replies {string}", (name: string, text: string) =>
  actor(name).send(text, true)
)
Then("{word} sees one reply to {string}", (name: string, text: string) =>
  expect(
    actor(name).post(text).getByText("1 reply", { exact: true })
  ).toBeVisible()
)
Then("{word} reads {string} in the thread", (name: string, text: string) =>
  expect(actor(name).thread.getByText(text, { exact: true })).toBeVisible()
)
When(
  "{word} starts a new line with Shift+Enter and types {string}",
  async (name: string, text: string) => {
    const input = actor(name).composer
    await input.press("Shift+Enter")
    await input.pressSequentially(text)
  }
)
When("{word} sends the draft", (name: string) =>
  actor(name).button("Send").click()
)
Then(
  "{word} sees one message with both lines",
  async (name: string, text: string) => {
    const messages = actor(name).page.getByRole("article")
    await expect(messages).toHaveCount(1)
    await expect(messages.locator("p")).toHaveJSProperty("textContent", text)
  }
)
When("{word} posts the Markdown:", async (name: string, text: string) => {
  const member = actor(name)
  await member.composer.fill(text)
  await member.composer.press("Enter")
  await expect(member.composer).toHaveValue("")
})
Then("{word} sees the rendered Markdown", async (name: string) => {
  const page = actor(name).page
  const message = page.getByRole("article").filter({
    has: page.getByRole("heading", { name: "Release notes", exact: true })
  })
  await expect(message).toBeVisible()
  await expect(message.locator(".ds-md strong").first()).toHaveText("Ready")
  await expect(message.locator("em", { hasText: "care" })).toHaveText("care")
  await expect(message.locator("del")).toHaveText("old")
  await expect(message.locator("code").first()).toHaveText("code")
  await expect(message.getByRole("listitem").first()).toContainText(
    "first item"
  )
  await expect(message.locator("li.task-list-item")).toHaveCount(2)
  await expect(message.locator("li.task-list-item input").first()).toBeChecked()
  await expect(
    message.locator("li.task-list-item input").last()
  ).not.toBeChecked()
  await expect(message.getByRole("blockquote")).toContainText("quoted note")
  await expect(message.getByRole("table")).toBeVisible()
  await expect(message.locator(".ds-md-table-wrap")).toBeVisible()
  await expect(message.locator("pre code")).toContainText(
    'const mention = "@ds"'
  )
  await expect(message.locator("pre code").getByRole("button")).toHaveCount(0)
  const guide = message.getByRole("link", { name: "Guide", exact: true })
  await expect(guide).toHaveAttribute("href", "https://example.com/docs")
  await expect(guide).toHaveAttribute("target", "_blank")
  await expect(guide).toHaveAttribute("rel", "noopener noreferrer")
  await expect(
    message.getByRole("button", { name: "@Alice", exact: true })
  ).toBeVisible()
  await expect(
    message.getByRole("button", { name: "@ds", exact: true })
  ).toHaveCount(0)
})
When("{word} accepts the suggested mention", (name: string) =>
  actor(name).composer.press("Enter")
)
When(
  "{word} picks {string} from the mentions",
  (name: string, mention: string) =>
    actor(name).page.getByRole("option", { name: mention, exact: true }).click()
)
When("{word} continues typing {string}", (name: string, text: string) =>
  actor(name).composer.pressSequentially(text)
)
Then("{word} sees that DS is mentioned", (name: string) =>
  expect(
    actor(name).page.getByText("DS mentioned", { exact: true })
  ).toBeVisible()
)
When("{word} taps the {string} shortcut", (name: string, label: string) =>
  actor(name).button(label).click()
)
Then("{word} is ready to dictate", (name: string) =>
  expect(actor(name).composer).toBeFocused()
)

Then(
  "{word} hovers over {string} and sees {string} as {string}",
  async (name: string, mention: string, label: string, role: string) => {
    const page = actor(name).page
    await page
      .getByRole("article")
      .getByRole("button", { name: mention, exact: true })
      .hover()
    const card = page.getByRole("dialog", { name: label, exact: true })
    await expect(card.getByText(label, { exact: true })).toBeVisible()
    await expect(card.getByText(role, { exact: true })).toBeVisible()
  }
)
