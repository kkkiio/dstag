import { PgClient } from "@effect/sql-pg"
import { PgliteClient } from "@effect/sql-pglite"
import { types as pgliteTypes } from "@electric-sql/pglite"
import { Layer, Redacted } from "effect"
import { SqlClient, SqlError } from "effect/sql"

/**
 * SQL client layer backed by an embedded PGlite instance.
 *
 * The official Effect PGlite client provides the generic `SqlClient` service
 * directly, without proxying the in-process database through a PostgreSQL
 * socket. When `dataDir` is omitted the database lives in memory only.
 */
export const pgliteClientLayer = (
  dataDir?: string
): Layer.Layer<SqlClient.SqlClient, SqlError.SqlError> =>
  PgliteClient.layer({
    ...(dataDir === undefined ? {} : { dataDir }),
    parsers: { [pgliteTypes.INT8]: (value) => BigInt(value) }
  })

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
