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
  const origin = `SELECT s.channel_id,tt.thread_id,t.id AS trigger_id
    FROM triggers t JOIN sources s ON s.id=t.source_id
    JOIN trigger_threads tt ON tt.trigger_id=t.id AND tt.is_primary
    JOIN "user" u ON u.id=t.actor
    WHERE u.email='${email}' AND t.addressed='mention'`
  await expect.poll(() => sql(origin), { timeout: 10000 }).not.toBe("")
  await sql(`WITH origin AS (${origin}), r AS (
    INSERT INTO agent_sessions(channel_id,role,alias)
    SELECT channel_id,'router',gen_random_uuid()::text FROM origin RETURNING *
  ), e AS (
    INSERT INTO evals(channel_id,thread_id,router_session_id,status,policy_version,completed_at)
    SELECT origin.channel_id,origin.thread_id,r.id,'completed','bdd',now() FROM r CROSS JOIN origin RETURNING *
  ), et AS (
    INSERT INTO eval_triggers(eval_id,trigger_id)
    SELECT e.id,origin.trigger_id FROM e CROSS JOIN origin RETURNING *
  ), d AS (
    INSERT INTO decisions(eval_id,primary_trigger_id,thread_id,kind,strength,policy_version)
    SELECT et.eval_id,et.trigger_id,origin.thread_id,'accept','explicit','bdd' FROM et CROSS JOIN origin RETURNING *
  ), evidence AS (
    INSERT INTO decision_triggers SELECT id,primary_trigger_id FROM d
  ), m AS (
    INSERT INTO mandates(decision_id,policy_version,strength,scope)
    SELECT id,policy_version,strength,'Review the sign-in callback' FROM d RETURNING *
  ), work AS (
    INSERT INTO tickets(channel_id,decision_id,mandate_id,origin_thread_id,origin_trigger_id,alias,title)
    SELECT channel_id,decision_id,m.id,thread_id,trigger_id,gen_random_uuid()::text,'${title.replaceAll("'", "''")}'
    FROM m CROSS JOIN origin RETURNING id
  ), a AS (
    INSERT INTO assignments(ticket_id,alias,state,idle_at,worker_name)
    SELECT id,gen_random_uuid()::text,'running',now(),'devin_cloud' FROM work RETURNING id
  )
  INSERT INTO triggers(channel_id,kind,assignment_id,request_trigger_id,alias,content_snapshot,occurred_at)
  SELECT channel_id,'worker_response',a.id,trigger_id,gen_random_uuid()::text,'Checking Safari',now() FROM origin CROSS JOIN a`)
}
