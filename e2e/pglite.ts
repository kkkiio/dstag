import { PGlite, types as pgliteTypes } from "@electric-sql/pglite"
import { dataDir } from "@electric-sql/pglite-prepopulatedfs"
import { PgliteClient } from "@effect/sql-pglite"
import { Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"

const installResetFunctionSql = `
CREATE OR REPLACE FUNCTION pg_temp.dstag_test_reset() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  tbl text;
  seq text;
  has_rows boolean;
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);
  FOR tbl IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I LIMIT 1)', tbl) INTO has_rows;
    IF has_rows THEN
      EXECUTE format('DELETE FROM public.%I', tbl);
    END IF;
  END LOOP;
  FOR seq IN
    SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' AND last_value IS NOT NULL
  LOOP
    EXECUTE format('ALTER SEQUENCE public.%I RESTART', seq);
  END LOOP;
END;
$$;
`

interface SharedPgliteState {
  readonly db: PGlite
  readonly appliedSchemas: Set<string>
}

let sharedPglitePromise: Promise<SharedPgliteState> | undefined

const acquireSharedPglite = async (schemaSql: string): Promise<PGlite> => {
  sharedPglitePromise ??= (async () => {
    const loadDataDir = await dataDir()
    const db = await PGlite.create({
      loadDataDir,
      relaxedDurability: true,
      parsers: { [pgliteTypes.INT8]: (value) => BigInt(value) }
    })
    await db.exec(installResetFunctionSql)
    return { db, appliedSchemas: new Set<string>() }
  })()
  const state = await sharedPglitePromise
  if (!state.appliedSchemas.has(schemaSql)) {
    await state.db.exec(schemaSql)
    state.appliedSchemas.add(schemaSql)
  }
  await state.db.query("SELECT pg_temp.dstag_test_reset()")
  return state.db
}

/**
 * Provides a process-shared in-memory PGlite SQL layer with the supplied schema and reset helper applied.
 *
 * Reuses a single underlying `PGlite` WASM instance per worker process so the Postgres runtime and prepopulated filesystem initialize at most once, resetting all `public` tables and identity sequences when the layer is built.
 *
 * @param schemaSql - Idempotent SQL DDL statements to apply if not already applied on the shared instance.
 * @returns A `Layer` providing both `PgliteClient` and `SqlClient`, or failing with `SqlError` if initialization or DDL execution fails.
 */
export const migratedPgliteLayer = (
  schemaSql: string
): Layer.Layer<
  PgliteClient.PgliteClient | SqlClient.SqlClient,
  SqlError.SqlError
> =>
  Layer.unwrap(
    Effect.map(
      Effect.tryPromise({
        try: () => acquireSharedPglite(schemaSql),
        catch: (cause) =>
          new SqlError.SqlError({
            reason: new SqlError.UnknownError({
              cause,
              message: "Failed to initialize shared test PGlite instance",
              operation: "migratedPgliteLayer"
            })
          })
      }),
      (liveClient) => PgliteClient.layer({ liveClient })
    )
  )

/**
 * Clears all rows from non-empty `public` tables and restarts used sequences on a shared test database.
 *
 * Uses a transaction-local `session_replication_role = 'replica'` setting inside `pg_temp.dstag_test_reset()` so foreign-key enforcement remains active outside the reset call; fails with `SqlError` if `migratedPgliteLayer` did not install the reset function or if an open transaction holds a conflicting lock.
 */
export const resetTestDatabase: Effect.Effect<
  void,
  SqlError.SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`SELECT pg_temp.dstag_test_reset()`
})

/**
 * Wraps an enclosing shared `SqlClient` layer so each per-test build resets all `public` tables and identity sequences before downstream services run.
 *
 * Intended to be composed with `Layer.provideMerge(resetSqlLayer)` inside `it.layer(..., { buildPerTest: true })` or per-test `Effect.provide`; fails with `SqlError` if the reset query fails.
 */
export const resetSqlLayer: Layer.Layer<
  SqlClient.SqlClient,
  SqlError.SqlError,
  SqlClient.SqlClient
> = Layer.effect(
  SqlClient.SqlClient,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* resetTestDatabase
    return sql
  })
)
