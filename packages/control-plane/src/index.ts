import { fileURLToPath } from "node:url"

export { Api } from "./api/Api.js"
export { SystemApi } from "./api/System.js"
export * from "./api/Workspace.js"
export * from "./domain/RouterControlPlane.js"
export * from "./domain/Runtime.js"
export * from "./memory/SessionLogMemory.js"
export * from "./persistence/Rows.js"
export { SqlAssignmentStore } from "./persistence/SqlAssignmentStore.js"
export { SqlRouterControlPlane } from "./persistence/SqlRouterControlPlane.js"

/**
 * Absolute path to the idempotent control-plane schema migration.
 *
 * The path resolves identically from `src/` and the compiled `dist/` output
 * because `migrations/` sits next to both directories in the package.
 */
export const schemaSqlPath = fileURLToPath(
  new URL("../migrations/schema.sql", import.meta.url)
)
