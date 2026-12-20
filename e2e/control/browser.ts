import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { expect, type Page } from "@playwright/test"
import type { Member } from "../drivers/member.ts"
import { required, type Args } from "./args.ts"

function locate(member: Member, a: Args) {
  const scope = a.region
    ? member.page.getByRole("region", { name: a.region, exact: true })
    : a.post
      ? member.post(a.post)
      : a.thread
        ? member.thread
        : member.page
  const exact = a.exact
  if (a.role)
    return scope.getByRole(a.role as Parameters<Page["getByRole"]>[0], {
      name: a.name,
      exact
    })
  if (a.title) return scope.getByTitle(a.title, { exact })
  if (a.placeholder) return scope.getByPlaceholder(a.placeholder, { exact })
  return scope.getByText(
    required(a.text, "a target (--role, --title, --placeholder or --text)"),
    { exact }
  )
}

export async function browser(
  member: Member,
  url: string,
  a: Args,
  cwd: string,
  run: string
) {
  const page = member.page
  const timeout = Number(a.timeout ?? 10000)
  if (!Number.isSafeInteger(timeout) || timeout < 1)
    throw Error("Expected positive --timeout in ms")
  page.setDefaultTimeout(timeout)
  function output(suffix: string) {
    const path = a.path
      ? resolve(cwd, a.path)
      : resolve(run, Date.now() + suffix)
    mkdirSync(dirname(path), { recursive: true })
    return path
  }
  switch (a.action) {
    case "open":
      await page.goto(url)
      break
    case "reload":
      await page.reload()
      break
    case "login":
      await member.login()
      await member.button("Account menu").waitFor()
      break
    case "viewport": {
      const dimensions = /^([1-9][0-9]{1,3})x([1-9][0-9]{1,3})$/.exec(
        required(a.value, "--value")
      )
      if (!dimensions) throw Error("Expected WIDTHxHEIGHT")
      await page.setViewportSize({
        width: Number(dimensions[1]),
        height: Number(dimensions[2])
      })
      break
    }
    case "press":
      await page.keyboard.press(required(a.key, "--key"))
      break
    case "click":
      await locate(member, a).click()
      break
    case "hover":
      await locate(member, a).hover()
      break
    case "fill":
      await locate(member, a).fill(required(a.value, "--value"))
      break
    case "select":
      await locate(member, a).selectOption(required(a.value, "--value"))
      break
    case "check":
    case "uncheck": {
      const checkbox = locate(member, a)
      const checked = a.action === "check"
      if ((await checkbox.isChecked()) !== checked) await checkbox.click()
      await expect(checkbox).toBeChecked({ checked, timeout })
      break
    }
    case "upload": {
      const scope = a.thread
        ? member.thread
        : page.locator("form").filter({ has: member.composer })
      await scope
        .locator('input[type="file"]')
        .setInputFiles(resolve(cwd, required(a.path, "--path")))
      break
    }
    case "wait":
      await locate(member, a).waitFor({
        state: a.hidden ? "hidden" : "visible"
      })
      break
    case "count": {
      const count = await locate(member, a).count()
      if (a.expect === undefined ? count === 0 : count !== Number(a.expect))
        throw Error(
          "Expected " + (a.expect ?? "at least one") + ", found " + count
        )
      return count
    }
    case "snapshot": {
      const snapshot = await page.locator("body").ariaSnapshot()
      if (a.path) writeFileSync(output(".txt"), snapshot + "\n")
      return snapshot
    }
    case "screenshot": {
      const path = output(".png")
      await page.screenshot({ path, fullPage: a["full-page"] })
      return { path, url: page.url() }
    }
    default:
      throw Error("Unknown browser action. See --help.")
  }
  return { action: a.action, url: page.url() }
}

export async function chat(member: Member, a: Args) {
  const text = required(a.text, "--text")
  if (!text.trim()) throw Error("Message is empty")
  if (a.command === "agent" && a.action === "prompt") {
    const request = text.startsWith("@ds ") ? text : "@ds " + text
    await member.send(request)
    await member.post(request).getByTitle("Open thread").click()
    await member.thread.waitFor()
  } else if (a.command === "chat" && a.action === "thread") {
    await member.post(text).getByTitle("Open thread").click()
    await member.thread.waitFor()
  } else if (
    a.command === "chat" &&
    (a.action === "send" || a.action === "reply")
  ) {
    await member.send(text, a.action === "reply")
  } else throw Error("Unknown chat action")
  return { action: a.action, url: member.page.url() }
}
