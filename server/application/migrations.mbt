///|
async fn dstag_migrations() -> Array[@migration.Migration] {
  [
    @migration.Migration::load(
      dir="../migrations/dstag/v0001_init",
      dialect=@migration.Dialect::Postgres,
    ),
  ]
}

///|
async fn dschat_migrations() -> Array[@migration.Migration] {
  [
    @migration.Migration::load(
      dir="../migrations/dschat/v0001_init",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dschat/v0002_reaction_actors",
      dialect=@migration.Dialect::Postgres,
    ),
  ]
}

///|
async fn apply_migrations(
  conn : @database.Conn,
  name : String,
  schema_path : String,
  migrations : Array[@migration.Migration],
) -> Unit {
  let migrator = @migration.Migrator::new(
    conn~,
    dialect=@migration.Dialect::Postgres,
    migrations_table="\{name}_migrations",
    records_table="\{name}_migration_records",
  )
  let statuses = migrator.status(migrations[:])
  if statuses.iter().all(status => !status.applied) {
    let schema = @fs.read_file(schema_path).text()
    migrator.bootstrap(schema~, migrations=migrations[:])
  } else {
    ignore(migrator.up(migrations[:]))
  }
}

///|
/// Apply pending core and chat migrations to the shared PostgreSQL database.
/// Creates the dstag and dschat migration bookkeeping tables, bootstraps empty
/// bookkeeping from the schema snapshot, and serializes concurrent runs with a
/// PostgreSQL session advisory lock. Raises when loading a migration script,
/// reading a schema snapshot, or applying a migration fails.
pub async fn migrate(db : @database.DB) -> Unit {
  db.with_conn(conn => {
    ignore(conn.query_one("SELECT pg_advisory_lock(0)"))
    defer @async.protect_from_cancel(() => {
      ignore(conn.query_one("SELECT pg_advisory_unlock(0)"))
    })
    apply_migrations(
      conn,
      "dstag",
      "../migrations/dstag/schema.sql",
      dstag_migrations(),
    )
    apply_migrations(
      conn,
      "dschat",
      "../migrations/dschat/schema.sql",
      dschat_migrations(),
    )
  })
}
