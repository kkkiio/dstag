import { When, Then } from "@cucumber/cucumber"
import { expect } from "@playwright/test"
import { actor } from "../support/world.ts"

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
)

async function attachFile(
  name: string,
  filename: string,
  mimeType: string,
  content: Buffer
) {
  await actor(name)
    .page.locator('input[type="file"]')
    .setInputFiles({ name: filename, mimeType, buffer: content })
}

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
When(
  "{word} attaches the image {string}",
  async (name: string, filename: string) => {
    await attachFile(name, filename, "image/png", tinyPng)
  }
)
When(
  "{word} attaches the unsupported file {string}",
  async (name: string, filename: string) => {
    await attachFile(
      name,
      filename,
      "image/svg+xml",
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    )
  }
)
Then(
  "{word} sees the pending attachment {string} as ready",
  async (name: string, filename: string) => {
    const preview = actor(name)
      .page.getByRole("group", { name: "Pending attachments" })
      .locator(".ds-attachment-preview")
      .filter({ hasText: filename })
    await expect(preview).toBeVisible()
    await expect(preview).toHaveAttribute("data-state", "ready")
    await expect(preview.locator("img")).toHaveAttribute("src", /^blob:/)
  }
)
When(
  "{word} removes the pending attachment {string}",
  async (name: string, filename: string) => {
    await actor(name)
      .page.getByRole("button", {
        name: `Remove ${filename}`,
        exact: true
      })
      .click()
  }
)
Then("{word} sees no pending attachments", (name: string) =>
  expect(actor(name).page.locator(".ds-attachment-preview")).toHaveCount(0)
)
Then(
  "{word} sees the attachment error {string}",
  async (name: string, text: string) => {
    await expect(actor(name).page.getByRole("alert")).toHaveText(text)
  }
)
Then(
  "{word} sees the attached image {string}",
  async (name: string, filename: string) => {
    const page = actor(name).page
    const article = page.getByRole("article").filter({
      has: page.getByRole("img", { name: filename, exact: true })
    })
    await expect(article).toBeVisible({ timeout: 9000 })
    const image = article.getByRole("img", { name: filename, exact: true })
    await expect(image).toBeVisible()
    const link = article.getByRole("link", { name: filename, exact: true })
    await expect(link).toHaveAttribute("target", "_blank")
    await expect(link).toHaveAttribute("rel", "noopener noreferrer")
    const src = await image.getAttribute("src")
    if (!src) throw Error("Missing attachment image source")
    const channels = await page.evaluate(async () => {
      const response = await fetch("/api/me")
      const viewer = (await response.json()) as {
        channels: { id: string; name: string }[]
      }
      return viewer.channels
    })
    const channel = channels.find((entry) => entry.name === "support")
    if (!channel) throw Error("Missing support Channel")
    expect(src).toMatch(
      new RegExp(`^/api/channels/${channel.id}/attachments/[^/]+$`)
    )
    const attachments = await page.evaluate(async (channelId) => {
      const response = await fetch(`/api/channels/${channelId}/messages`)
      const messages = (await response.json()) as {
        attachments: { name: string; url: string }[]
      }[]
      return messages.flatMap((message) => message.attachments)
    }, channel.id)
    const attachment = attachments.find((entry) => entry.name === filename)
    if (!attachment) throw Error("Missing attachment metadata")
    expect(src).toBe(attachment.url)
    await expect(image).toHaveJSProperty("complete", true)
    await expect
      .poll(() =>
        image.evaluate((element) => {
          const image = element as unknown as { naturalWidth: number }
          return image.naturalWidth
        })
      )
      .toBeGreaterThan(0)
    const fetched = await page.evaluate(async (url) => {
      const response = await fetch(url)
      return {
        status: response.status,
        type: response.headers.get("content-type")
      }
    }, src)
    expect(fetched).toEqual({ status: 200, type: "image/png" })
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

When("{word} opens the installed app", async (name: string) => {
  const page = actor(name).page
  const ready = async () =>
    page.evaluate(async () => {
      const target = globalThis as unknown as {
        navigator: {
          serviceWorker?: {
            ready: Promise<unknown>
            controller: unknown
          }
        }
      }
      const serviceWorker = target.navigator.serviceWorker
      if (!serviceWorker) return false
      await serviceWorker.ready
      return Boolean(serviceWorker.controller)
    })
  if (!(await ready())) {
    await page.reload()
    if (!(await ready())) throw Error("Service worker did not take control")
  }
})

Then("{word}'s app manifest registers a share target", async (name: string) => {
  const manifest = await actor(name).page.evaluate(async () => {
    const response = await fetch("/manifest.webmanifest")
    return {
      ok: response.ok,
      body: (await response.json()) as {
        icons: { sizes: string; purpose?: string }[]
        share_target: {
          action: string
          method: string
          enctype: string
          params: {
            title: string
            text: string
            url: string
            files: { name: string; accept: string[] }[]
          }
        }
      }
    }
  })
  expect(manifest.ok).toBe(true)
  expect(manifest.body.icons.map((icon) => icon.sizes)).toEqual(
    expect.arrayContaining(["192x192", "512x512"])
  )
  expect(manifest.body.icons.some((icon) => icon.purpose === "maskable")).toBe(
    true
  )
  expect(manifest.body.share_target).toEqual({
    action: "/share",
    method: "POST",
    enctype: "multipart/form-data",
    params: {
      title: "title",
      text: "text",
      url: "url",
      files: [
        {
          name: "images",
          accept: ["image/png", "image/jpeg", "image/webp", "image/gif"]
        }
      ]
    }
  })
})

When(
  "{word} shares the image {string} with the app",
  async (name: string, filename: string) => {
    const page = actor(name).page
    const target = await page.evaluate(
      async ({ filename, encoded }) => {
        const bytes = Uint8Array.from(atob(encoded), (char) =>
          char.charCodeAt(0)
        )
        const form = new FormData()
        form.append("text", "Shared screenshot")
        form.append(
          "images",
          new File([bytes], filename, { type: "image/png" })
        )
        const response = await fetch("/share", { method: "POST", body: form })
        return response.url
      },
      { filename, encoded: tinyPng.toString("base64") }
    )
    if (!target.includes("/share?id="))
      throw Error(`Share target did not redirect: ${target}`)
    await page.goto(target)
  }
)

Then("{word}'s pending share is cleared", async (name: string) => {
  const page = actor(name).page
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const storage = globalThis as unknown as {
          caches: {
            open(name: string): Promise<{ keys(): Promise<unknown[]> }>
          }
        }
        const cache = await storage.caches.open("dstag-share-target-v1")
        return (await cache.keys()).length
      })
    )
    .toBe(0)
})

When("{word} drafts {string} in the thread", (name: string, text: string) =>
  actor(name).thread.getByPlaceholder("Reply in thread").fill(text)
)
When("{word} expands the thread", (name: string) =>
  actor(name).button("Expand thread").click()
)
When("{word} restores the split view", (name: string) =>
  actor(name).button("Restore split view").click()
)
When("{word} views the conversation on a phone-sized screen", (name: string) =>
  actor(name).page.setViewportSize({ width: 390, height: 740 })
)
Then("{word} sees only the thread conversation", async (name: string) => {
  await expect(actor(name).composer).toBeHidden()
  await expect(
    actor(name).thread.getByPlaceholder("Reply in thread")
  ).toBeInViewport()
})
Then("{word}'s thread draft is {string}", (name: string, text: string) =>
  expect(actor(name).thread.getByPlaceholder("Reply in thread")).toHaveValue(
    text
  )
)
When("{word} closes the thread", (name: string) =>
  actor(name).button("Close thread").click()
)
