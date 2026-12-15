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
