import { expect, type Page } from "@playwright/test"

export class Member {
  page: Page
  account: { email: string; password: string }

  constructor(page: Page, account: Member["account"]) {
    this.page = page
    this.account = account
  }
  async login(password = this.account.password) {
    await this.page.getByLabel("Email").fill(this.account.email)
    await this.page.getByLabel("Password").fill(password)
    await this.button("Sign in").click()
  }
  button(name: string) {
    return this.page.getByRole("button", { name, exact: true })
  }
  async create(channel: string) {
    await this.page.getByTitle("New channel").click()
    await this.page.getByLabel("Channel name").fill(channel)
    await this.page
      .getByRole("dialog")
      .getByRole("button", { name: "Create channel" })
      .click()
    await this.inChat(channel)
  }
  async inChat(channel: string) {
    await expect(
      this.page.getByRole("heading", { name: "# " + channel, exact: true })
    ).toBeVisible()
    await expect(
      this.page.getByPlaceholder("Message #" + channel, { exact: true })
    ).toBeVisible()
  }
  get composer() {
    return this.page.getByPlaceholder(/^Message #/)
  }
  get thread() {
    return this.page.getByRole("complementary").filter({
      has: this.page.getByRole("heading", { name: "Thread", exact: true })
    })
  }
  post(text: string) {
    return this.page
      .getByRole("article")
      .filter({ has: this.page.getByTitle("Open thread") })
      .filter({
        has: this.page
          .locator("p")
          .filter({
            hasText: new RegExp(
              "^" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$"
            )
          })
      })
  }
  async send(text: string, reply = false) {
    const input = reply
      ? this.thread.getByPlaceholder("Reply in thread")
      : this.composer
    await input.fill(text)
    await input.press("Enter")
    await expect(input).toHaveValue("")
    await expect(
      (reply ? this.thread : this.post(text)).getByText(text, { exact: true })
    ).toBeVisible()
  }
}
