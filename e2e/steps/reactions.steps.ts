import { When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor } from "../support/world.ts"

When(
  "{word} reacts to {string} with {string}",
  async (name: string, text: string, emoji: string) => {
    const post = actor(name).post(text)
    await post.getByTitle("Add reaction").click()
    await post.getByRole("button", { name: emoji, exact: true }).click()
  }
)
When(
  "{word} withdraws {string} from {string}",
  (name: string, emoji: string, text: string) =>
    actor(name)
      .post(text)
      .getByRole("button", { name: emoji, pressed: true })
      .click()
)
Then(
  "{word} sees no reactions on {string}",
  async (name: string, text: string) => {
    const post = actor(name).post(text)
    await expect(post).toBeVisible()
    await expect(post.locator("button[aria-pressed]")).toHaveCount(0)
  }
)
Then(
  "{word} sees {int} {string} reaction(s) on {string} including her/his own",
  (name: string, count: number, emoji: string, text: string) =>
    expect(
      actor(name)
        .post(text)
        .getByRole("button", {
          name: emoji + " " + count,
          exact: true,
          pressed: true
        })
    ).toBeVisible({ timeout: 9000 })
)
Then(
  "{word} sees {int} {string} reaction(s) on {string} from others",
  (name: string, count: number, emoji: string, text: string) =>
    expect(
      actor(name)
        .post(text)
        .getByRole("button", {
          name: emoji + " " + count,
          exact: true,
          pressed: false
        })
    ).toBeVisible({ timeout: 9000 })
)
