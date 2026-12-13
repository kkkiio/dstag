import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const repository = "https://github.com/kkkiio/moondark"

export function moonDarkMain() {
  const cwd = mkdtempSync(join(tmpdir(), "dstag-moondark-"))
  function git(...args: string[]) {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 30000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    }).trim()
  }
  try {
    git(
      "clone",
      "--quiet",
      "--bare",
      "--depth=1",
      "--branch=main",
      repository + ".git",
      "."
    )
    const sha = git("rev-parse", "HEAD")
    const paths = git("ls-tree", "-r", "--name-only", "HEAD").split("\n")
    const sources = paths.filter(
      (path) => path.endsWith(".mbt") && !path.endsWith("test.mbt")
    )
    const adapters = sources
      .filter(
        (path) =>
          /^[^/]+\/database\/[^/]+\.mbt$/.test(path) &&
          !path.startsWith("core/")
      )
      .filter((path) =>
        /impl @\w+\.Driver for/.test(git("show", "HEAD:" + path))
      )
    const migrations = paths
      .filter(
        (path) =>
          path.startsWith("core/migration/") && /\.(mbt|sql)$/.test(path)
      )
      .filter((path) => /mysql/i.test(git("show", "HEAD:" + path)))
    const contracts = sources.filter(
      (path) =>
        path.startsWith("core/database/driver/") &&
        /trait Driver\b/.test(git("show", "HEAD:" + path))
    )
    if (
      !migrations.length ||
      !contracts.length ||
      !adapters.length ||
      paths.some(
        (path) =>
          /(^|\/)(mysql|mariadb)(\/|\.mbt$)/i.test(path) &&
          !path.startsWith("core/migration/")
      )
    ) {
      throw Error(
        `Review the MySQL investigation assumptions before using MoonDark ${sha}. The database adapter or migration layout changed.`
      )
    }
    return { sha, migrations, contracts, adapters }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
