import { expect } from "@playwright/test"
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql"

export async function finishLive(
  db: StartedPostgreSqlContainer,
  passed: boolean,
  worker: boolean
) {
  async function query(sql: string) {
    const result = await db.exec([
      "psql",
      "-U",
      db.getUsername(),
      "-d",
      db.getDatabase(),
      "-At",
      "-c",
      sql
    ])
    if (result.exitCode) throw Error(result.output)
    return result.output.trim()
  }
  const active =
    "SELECT id,status FROM agent_sessions WHERE role='worker' AND status <> 'ended'"
  try {
    if (passed) {
      expect(await query("SELECT count(*) FROM tickets")).toBe(
        worker ? "1" : "0"
      )
      if (worker)
        expect(await query("SELECT outcome FROM tickets")).toBe("stopped")
      await expect
        .poll(() => query(active), { timeout: 75000, intervals: [1000, 2000] })
        .toBe("")
    }
  } finally {
    if (!passed || (await query(active))) {
      console.error(
        "Live queue status (task | status | attempts):",
        await query(
          "SELECT queue_name,task_name,status,attempts FROM dschat_tasks ORDER BY enqueued_at"
        )
      )
      const sessions = await query(active)
      if (sessions)
        console.error("Unfinished live Worker test sessions:", sessions)
    }
  }
}
