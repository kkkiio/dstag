import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql"

export async function state(db: StartedPostgreSqlContainer, channel: string) {
  if (!/^\d+$/.test(channel)) throw Error("Expected a numeric Channel ID")
  const sql = `SELECT json_build_object(
    'channel',$1::text,
    'sessions', coalesce((
      SELECT json_agg(json_build_object('id',s.id::text,
        'status',s.status,'createdAt',s.created_at,'endedAt',s.ended_at,
        'entries',(SELECT count(*) FROM session_entries WHERE session_id=s.id))
        ORDER BY s.id)
      FROM agent_sessions s WHERE s.channel_id=$1 AND s.role='servant'), '[]'::json),
    'unreadEvents',(SELECT count(*) FROM events e
      JOIN threads th ON th.id=e.thread_id
      JOIN sources s ON s.id=th.source_id
      LEFT JOIN servant_offsets o ON o.thread_id=th.id
      WHERE s.channel_id=$1 AND e.id>COALESCE(o.last_event_id,0)),
    'recentReferences',(SELECT count(*) FROM memory_l1_entries WHERE channel_id=$1)
  )`.replaceAll("$1", channel)
  const rows = await db.exec([
    "psql",
    "-U",
    db.getUsername(),
    "-d",
    db.getDatabase(),
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    sql
  ])
  if (rows.exitCode) throw Error(rows.output)
  return JSON.parse(rows.output)
}
