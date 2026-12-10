import { describe, it, assert } from "@effect/vitest"
import { PgClient } from "@effect/sql-pg"
import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"

describe("PGlite test database", () => {
  it.live("serves PostgreSQL queries through the Effect SQL client", () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => PGlite.create(),
          catch: (cause) => cause
        }),
        (db) => Effect.promise(() => db.close())
      )

      const server = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            const server = new PGLiteSocketServer({
              db,
              host: "127.0.0.1",
              port: 0,
              maxConnections: 4
            })
            await server.start()
            return server
          },
          catch: (cause) => cause
        }),
        (server) => Effect.promise(() => server.stop())
      )

      const [host, port] = server.getServerConn().split(":")
      const SqlLive = PgClient.layer({
        host,
        port: Number(port),
        database: "postgres",
        username: "postgres",
        maxConnections: 2
      })

      const rows = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        return yield* sql<{ readonly answer: number }>`SELECT 1 AS answer`
      }).pipe(Effect.provide(SqlLive))

      assert.deepStrictEqual(rows, [{ answer: 1 }])
    })
  )
})
