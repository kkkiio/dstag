import { Given, When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor, workspace } from "../support/world.ts"
import { acceptedTicket } from "../infrastructure/ticket.ts"

Given(
  "DS has accepted {word}'s request as {string}",
  (name: string, title: string) => {
    return acceptedTicket(workspace.db, actor(name).account.email, title)
  }
)
When("{word} opens Tickets", (name: string) =>
  actor(name).button("Tickets").click()
)
Then("{word} sees no Tickets", (name: string) =>
  expect(
    actor(name).page.getByText("No tickets yet", { exact: true })
  ).toBeVisible()
)
Then("{word} sees the Ticket {string}", (name: string, title: string) =>
  expect(actor(name).page.getByText(title, { exact: true })).toBeVisible()
)
When("{word} opens the Ticket {string}", (name: string, title: string) =>
  actor(name).page.getByText(title, { exact: true }).click()
)
const details = (name: string) =>
  actor(name)
    .page.getByRole("complementary")
    .filter({ hasText: "Ticket details" })
Then("{word} sees the original scope {string}", (name: string, text: string) =>
  expect(details(name).getByText(text, { exact: true })).toBeVisible()
)
Then("{word} sees the progress report {string}", (name: string, text: string) =>
  expect(details(name).getByText(text, { exact: true })).toBeVisible()
)
Then("{word} can only read the Ticket", async (name: string) => {
  await expect(
    actor(name).page.getByText("Read only", { exact: true })
  ).toBeVisible()
  await expect(details(name).getByRole("textbox")).toHaveCount(0)
  await expect(details(name).getByRole("button")).toHaveCount(1)
  await expect(details(name).getByTitle("Close details")).toBeVisible()
})
