import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

/** Raw SQL DDL for the core control-plane schema (`migrations/dstag.sql`). */
export const dstagSchemaSql = readFileSync(
  fileURLToPath(new URL("../migrations/dstag.sql", import.meta.url)),
  "utf8"
)

/** Raw SQL DDL for the dschat auth and workspace schema (`migrations/dschat.sql`). */
export const dschatSchemaSql = readFileSync(
  fileURLToPath(new URL("../migrations/dschat.sql", import.meta.url)),
  "utf8"
)

/** Combined SQL DDL for full server end-to-end tests in migration order. */
export const serverSchemaSql = `${dstagSchemaSql}\n${dschatSchemaSql}`
