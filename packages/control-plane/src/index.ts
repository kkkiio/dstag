import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export { Api } from "./api/Api.js"
export { SystemApi } from "./api/System.js"
export * from "./api/Workspace.js"
export * from "./domain/ChannelSettings.js"
export * from "./domain/RouterControlPlane.js"
export * from "./domain/RouterOrchestration.js"
export * from "./domain/Runtime.js"
export * from "./memory/SessionLogMemory.js"
export * from "./persistence/Rows.js"
export { SqlAssignmentStore } from "./persistence/SqlAssignmentStore.js"
export { SqlRouterControlPlane } from "./persistence/SqlRouterControlPlane.js"
export { SqlRouterOrchestration } from "./persistence/SqlRouterOrchestration.js"

const findMigrationsDir = (): string => {
  let current = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const candidate = join(current, "migrations")
    if (existsSync(join(candidate, "dstag/schema.sql"))) return candidate
    const parent = dirname(current)
    if (parent === current) {
      throw new Error("Could not locate the repository migrations directory")
    }
    current = parent
  }
}

const migrationsDir = findMigrationsDir()

/**
 * Absolute paths to the idempotent SQL migrations in dependency order.
 *
 * The migration directory is discovered by walking upward from either the
 * TypeScript source or compiled package output. In the packaged server image
 * the same files are copied to `/app/migrations`, where the upward search
 * also finds them.
 */
export const schemaSqlPaths = [
  join(migrationsDir, "dstag/schema.sql"),
  join(migrationsDir, "dschat/schema.sql")
] as const
