import { Given, When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor } from "../support/world.ts"

Given(
  "{word} creates the Channel {string}",
  async (name: string, channel: string) => {
    await actor(name).create(channel)
  }
)
Then("{word} has no Channels", async (name: string) => {
  await expect(
    actor(name).page.getByRole("heading", { name: "Create your first channel" })
  ).toBeVisible()
  await expect(actor(name).page.getByRole("article")).toHaveCount(0)
})
When(
  "{word} adds {word} to the Channel",
  async (name: string, other: string) => {
    const { page } = actor(name)
    await page.getByTitle("Channel settings").click()
    await page.getByRole("tab", { name: "Members" }).click()
    await page
      .getByLabel("Existing account email")
      .fill(actor(other).account.email)
    await actor(name).button("Add member").click()
    await expect(page.getByText(other, { exact: true })).toBeVisible()
    await page.getByRole("button", { name: /^Back to #/ }).click()
  }
)
When("{word} switches to {string}", async (name: string, channel: string) => {
  await actor(name).button(channel).click()
})
Then("{word} is in Chat in {string}", async (name: string, channel: string) => {
  await actor(name).inChat(channel)
})
Then(
  "{word} cannot see the Channel {string}",
  async (name: string, channel: string) => {
    await expect(
      actor(name)
        .page.getByRole("navigation", { name: "Channels", exact: true })
        .getByRole("button", { name: channel, exact: true })
    ).toHaveCount(0)
  }
)
