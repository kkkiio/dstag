import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const dstagSchemaSql = readFileSync(
  fileURLToPath(new URL("../migrations/dstag.sql", import.meta.url)),
  "utf8"
)
