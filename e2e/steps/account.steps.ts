import { Given, When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor, workspace } from "../support/world.ts"

Given("{word} signs in", async (name: string) => {
  const member = workspace.members.get(name) ?? (await workspace.visit(name))
  await member.login()
  await expect(member.button("Account menu")).toBeVisible()
})
When(
  "{word} tries to sign in with the wrong password",
  async (name: string) => {
    const member = await workspace.visit(name)
    await member.login("wrong-password")
  }
)
Then("{word} sees a sign-in error", async (name: string) => {
  await expect(actor(name).page.getByRole("alert")).toHaveText(
    "Incorrect email or password"
  )
})
When("{word} signs out", async (name: string) => {
  await actor(name).button("Account menu").click()
  await actor(name).page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(actor(name).button("Sign in")).toBeVisible()
})
When("{word} reloads the workspace", async (name: string) => {
  await actor(name).page.reload()
})
Then("{word} must sign in again", async (name: string) => {
  await expect(actor(name).button("Sign in")).toBeVisible()
})
When(
  "{word} starts signing in with {string}",
  async (name: string, email: string) => {
    const member = await workspace.visit(name)
    await member.page.getByLabel("Email").pressSequentially(email)
  }
)
Then("{word} sees no email warning", async (name: string) => {
  await expect(actor(name).page.getByRole("alert")).toHaveCount(0)
})
When("{word} submits the incomplete address", async (name: string) => {
  await actor(name).page.getByLabel("Password").fill("example")
  await actor(name).button("Sign in").click()
})
Then(
  "{word} sees a request for a valid email address",
  async (name: string) => {
    await expect(actor(name).page.getByRole("alert")).toHaveText(
      "Enter a valid email address."
    )
  }
)
