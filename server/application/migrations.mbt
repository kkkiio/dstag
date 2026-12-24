///|
async fn dstag_migrations() -> Array[@migration.Migration] {
  [
    @migration.Migration::load(
      dir="../migrations/dstag/v0001_init",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dstag/v0002_memory_raw_logs",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dstag/v0003_memory_wiki_files",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dstag/v0004_router_memory",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dstag/v0005_drop_session_parent",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dstag/v0006_subscription_foundation",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dstag/v0007_servant_events",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dstag/v0008_channel_consumer",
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
    @migration.Migration::load(
      dir="../migrations/dschat/v0003_task_queues",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dschat/v0004_attachments",
      dialect=@migration.Dialect::Postgres,
    ),
    @migration.Migration::load(
      dir="../migrations/dschat/v0005_message_progress",
      dialect=@migration.Dialect::Postgres,
    ),
  ]
}

///|
async fn apply_migrations(
  conn : @database.Conn,
  name : String,
  migrations : Array[@migration.Migration],
) -> Unit {
  let migrator = @migration.Migrator::new(
    conn~,
    dialect=@migration.Dialect::Postgres,
    migrations_table="\{name}_migrations",
    records_table="\{name}_migration_records",
  )
  ignore(migrator.up(migrations[:]))
}

///|
/// Apply pending core and chat migrations to the shared PostgreSQL database.
/// Creates the dstag and dschat migration bookkeeping tables, applies pending
/// migrations in order, and serializes concurrent runs with a PostgreSQL session
/// advisory lock. Raises when loading a migration script or applying a migration
/// fails.
pub async fn migrate(db : @database.DB) -> Unit {
  db.with_conn(conn => {
    ignore(conn.query_one("SELECT pg_advisory_lock(0)"))
    defer @async.protect_from_cancel(() => {
      ignore(conn.query_one("SELECT pg_advisory_unlock(0)"))
    })
    apply_migrations(conn, "dstag", dstag_migrations())
    apply_migrations(conn, "dschat", dschat_migrations())
  })
}
