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
    await expect(post.getByText(text, { exact: true })).toBeVisible()
  }
)
When("{word} filters messages by {string}", (name: string, text: string) =>
  actor(name).page.getByRole("searchbox").fill(text)
)
When("{word} clears the filter", (name: string) =>
  actor(name).page.getByRole("searchbox").clear()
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
When("{word} chooses Ask DS", (name: string) =>
  actor(name).button("Ask DS").click()
)
When("{word} continues typing {string}", (name: string, text: string) =>
  actor(name).composer.pressSequentially(text)
)
Then("{word} sees that DS is mentioned", (name: string) =>
  expect(
    actor(name).page.getByText("DS mentioned", { exact: true })
  ).toBeVisible()
)
