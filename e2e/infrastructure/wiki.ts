import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql"

export async function maintainedWikiFile(
  db: StartedPostgreSqlContainer,
  channel: string,
  name: string
) {
  const content =
    "# Redirect\nThe redirect lives in web/src/servant.ts.\nProgress: 50% done."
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
    `INSERT INTO memory_wiki_files(channel_id,name,content)
     SELECT id,'${name.replaceAll("'", "''")}',
     '${content.replaceAll("'", "''")}'
     FROM channels WHERE name='${channel.replaceAll("'", "''")}'
     ORDER BY id DESC LIMIT 1`
  ])
  if (result.exitCode !== 0) throw Error(result.output)
}
