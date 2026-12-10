import { types as pgliteTypes } from "@electric-sql/pglite"
import { dataDir } from "@electric-sql/pglite-prepopulatedfs"
import { PgliteClient } from "@effect/sql-pglite"
import { Context, Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"

const statements = (schemaSql: string): ReadonlyArray<string> =>
  schemaSql
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)

let prepopulatedDataDir: Promise<Blob> | undefined

const loadPrepopulatedDataDir = () => (prepopulatedDataDir ??= dataDir())

/** Creates a fresh in-memory PGlite SQL layer with the supplied schema applied. */
export const migratedPgliteLayer = (
  schemaSql: string
): Layer.Layer<SqlClient.SqlClient, SqlError.SqlError> =>
  Layer.unwrap(
    Effect.map(
      Effect.promise(() => loadPrepopulatedDataDir()),
      (loadDataDir) =>
        PgliteClient.layer({
          loadDataDir,
          relaxedDurability: true,
          parsers: { [pgliteTypes.INT8]: (value) => BigInt(value) }
        }).pipe(
          Layer.tap((context) => {
            const sql = Context.get(context, SqlClient.SqlClient)
            return Effect.forEach(statements(schemaSql), (statement) =>
              sql.unsafe(statement)
            )
          })
        )
    )
  )
