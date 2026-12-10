import { PgClient } from "@effect/sql-pg"
import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
import { Effect, Layer, Redacted } from "effect"
import { SqlClient, SqlError } from "effect/sql"

const connectionError = (operation: string) => (cause: unknown) =>
  new SqlError.SqlError({
    reason: new SqlError.ConnectionError({
      operation,
      message: cause instanceof Error ? cause.message : String(cause),
      cause
    })
  })

/**
 * SQL client layer backed by an embedded PGlite instance.
 *
 * A `PGLiteSocketServer` exposes the in-process database over the PostgreSQL
 * wire protocol so the regular `PgClient` driver is used everywhere. The pool
 * is pinned to one connection because PGlite is a single-connection engine;
 * when `dataDir` is omitted the database lives in memory only.
 */
export const pgliteClientLayer = (
  dataDir?: string
): Layer.Layer<SqlClient.SqlClient, SqlError.SqlError> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            dataDir === undefined ? PGlite.create() : PGlite.create(dataDir),
          catch: connectionError("pglite.create")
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
          catch: connectionError("pgliteSocketServer.start")
        }),
        (server) => Effect.promise(() => server.stop())
      )
      const [host, port] = server.getServerConn().split(":")
      return PgClient.layer({
        host,
        port: Number(port),
        database: "postgres",
        username: "postgres",
        maxConnections: 1
      })
    })
  )

/**
 * SQL client layer for the server: PostgreSQL when `databaseUrl` is set,
 * otherwise the embedded PGlite fallback.
 */
export const sqlClientLayer = (config: {
  readonly databaseUrl?: string
  readonly pgliteDir?: string
}): Layer.Layer<SqlClient.SqlClient, SqlError.SqlError> =>
  config.databaseUrl !== undefined
    ? PgClient.layer({
        url: Redacted.make(config.databaseUrl),
        maxConnections: 5
      })
    : pgliteClientLayer(config.pgliteDir)
