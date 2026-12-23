import { expect } from "@playwright/test"
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql"

export async function acceptedTicket(
  db: StartedPostgreSqlContainer,
  email: string,
  title: string
) {
  async function sql(query: string) {
    const result = await db.exec([
      "psql",
      "-U",
      db.getUsername(),
      "-d",
      db.getDatabase(),
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      query
    ])
    if (result.exitCode !== 0) throw Error(result.output)
    return result.output.trim()
  }
  const origin = `SELECT s.channel_id,e.thread_id,e.id AS event_id
    FROM events e JOIN sources s ON s.id=e.source_id
    JOIN "user" u ON u.id=e.actor
    WHERE u.email='${email}' AND e.addressed='mention'
    ORDER BY e.id DESC LIMIT 1`
  await expect.poll(() => sql(origin), { timeout: 10000 }).not.toBe("")
  await sql(`WITH origin AS (${origin}), work AS (
    INSERT INTO tickets(channel_id,origin_event_id,alias,title,brief)
    SELECT channel_id,event_id,gen_random_uuid()::text,'${title.replaceAll("'", "''")}','Review the sign-in callback'
    FROM origin RETURNING id,channel_id,origin_event_id
  ), a AS (
    INSERT INTO assignments(ticket_id,alias,state,idle_at,delivered_at,ended_at,ended_reason,worker_name)
    SELECT id,gen_random_uuid()::text,'ended',now(),now(),now(),'completed','worker'
    FROM work RETURNING id,ticket_id
  )
  INSERT INTO events(channel_id,thread_id,kind,assignment_id,request_event_id,alias,occurred_at,content_snapshot)
  SELECT o.channel_id,o.thread_id,'worker_response',a.id,o.event_id,gen_random_uuid()::text,now(),'Checking Safari'
  FROM origin o CROSS JOIN a`)
}
