import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

/**
 * Loads `KEY=value` pairs from a `.env` file into `process.env`.
 *
 * Existing environment variables win over file values. Lines that are blank,
 * comments, or lack `=` are skipped; single and double quotes around values
 * are stripped. The file content is never logged.
 */
export const loadDotEnv = (path = resolve(process.cwd(), ".env")): void => {
  if (!existsSync(path)) return
  const text = readFileSync(path, "utf8")
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const eq = trimmed.indexOf("=")
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = trimmed.slice(eq + 1).trim()
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    } else {
      const comment = value.indexOf(" #")
      if (comment !== -1) value = value.slice(0, comment).trimEnd()
    }
    if (process.env[key] === undefined) {
      process.env[key] = value
    }
  }
}

export type WorkerBackend = "local" | "devin" | "devin-acp"

/** Resolved runtime configuration for the ds-tag server process. */
export interface ServerConfig {
  readonly port: number
  readonly databaseUrl?: string
  readonly pgliteDir?: string
  readonly journalDir: string
  readonly routerPollMs: number
  readonly schedulerPollMs: number
  readonly routerPolicyVersion: string
  readonly workerBackend: WorkerBackend
  readonly devinAcp?: {
    readonly model: string
    readonly orgId?: string
  }
  readonly devin?: {
    readonly apiKey: string
    readonly orgId: string
  }
}

const positiveInt = (value: string | undefined, fallback: number): number => {
  if (value === undefined) return fallback
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * Reads server configuration from environment variables.
 *
 * `DATABASE_URL` selects PostgreSQL; without it an embedded PGlite database is
 * used (persisted under `DS_TAG_PGLITE_DIR` when set). `WORKER_BACKEND` is
 * `local`, `devin`, or `devin-acp`; the default `auto` uses the billed REST Devin backend only when
 * `DEVIN_SERVICE_TOKEN` or `DEVIN_API_KEY` and `DEVIN_ORG_ID` are both present.
 * Secret values are returned in the config object but never printed.
 */
export const loadServerConfig = (
  env: NodeJS.ProcessEnv = process.env
): ServerConfig => {
  const devinApiKey = env.DEVIN_SERVICE_TOKEN ?? env.DEVIN_API_KEY
  const devinOrgId = env.DEVIN_ORG_ID
  const devinConfigured =
    devinApiKey !== undefined &&
    devinApiKey.length > 0 &&
    devinOrgId !== undefined &&
    devinOrgId.length > 0
  const backendEnv = env.WORKER_BACKEND
  const workerBackend: WorkerBackend =
    backendEnv === "local"
      ? "local"
      : backendEnv === "devin-acp"
        ? "devin-acp"
        : backendEnv === "devin" && devinConfigured
          ? "devin"
          : devinConfigured
            ? "devin"
            : "local"

  return {
    port: positiveInt(env.PORT, 3000),
    databaseUrl:
      env.DATABASE_URL !== undefined && env.DATABASE_URL.length > 0
        ? env.DATABASE_URL
        : undefined,
    pgliteDir:
      env.DS_TAG_PGLITE_DIR !== undefined && env.DS_TAG_PGLITE_DIR.length > 0
        ? env.DS_TAG_PGLITE_DIR
        : undefined,
    journalDir:
      env.ROUTER_JOURNAL_DIR ?? resolve(process.cwd(), ".ds-tag/journals"),
    routerPollMs: positiveInt(env.ROUTER_POLL_MS, 2000),
    schedulerPollMs: positiveInt(env.SCHEDULER_POLL_MS, 1000),
    routerPolicyVersion: env.ROUTER_POLICY_VERSION ?? "policy-v1",
    workerBackend,
    devinAcp:
      workerBackend === "devin-acp"
        ? {
            model: env.DEVIN_WORKER_MODEL ?? "swe-2-1-high",
            ...(devinOrgId !== undefined && devinOrgId.length > 0
              ? { orgId: devinOrgId }
              : {})
          }
        : undefined,
    devin:
      workerBackend === "devin" && devinConfigured
        ? { apiKey: devinApiKey, orgId: devinOrgId }
        : undefined
  }
}
