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

export type WorkerBackend = "local" | "devin-acp"

/** Optional Better Auth settings used when PostgreSQL is configured. */
export interface BetterAuthServerConfig {
  readonly secret?: string
  readonly baseURL: string
  readonly trustedOrigins: ReadonlyArray<string>
  readonly email: {
    readonly from: string
    readonly smtpUrl?: string
    readonly consoleFallback?: boolean
  }
  readonly passkey?: {
    readonly rpId?: string
  }
}

/** Resolved runtime configuration for the dstag server process. */
export interface ServerConfig {
  readonly port: number
  readonly databaseUrl?: string
  readonly pgliteDir?: string
  readonly betterAuth: BetterAuthServerConfig
  readonly journalDir: string
  readonly routerPollMs: number
  readonly schedulerPollMs: number
  readonly routerPolicyVersion: string
  readonly workerBackend: WorkerBackend
  readonly devinAcp?: {
    readonly model: string
    readonly orgId?: string
  }
}

const positiveInt = (value: string | undefined, fallback: number): number => {
  if (value === undefined) return fallback
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const trustedOrigins = (value: string | undefined): ReadonlyArray<string> => {
  const origins = value
    ?.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0)
  return origins !== undefined && origins.length > 0
    ? origins
    : ["http://localhost:5173"]
}

/**
 * Reads server configuration from environment variables.
 *
 * `DATABASE_URL` selects PostgreSQL; without it an embedded PGlite database is
 * used (persisted under `DSTAG_PGLITE_DIR` when set). Better Auth routes are
 * enabled only for PostgreSQL. `BETTER_AUTH_URL` defaults to the server's
 * local HTTP origin, `BETTER_AUTH_TRUSTED_ORIGINS` is a comma-separated list
 * that defaults to the Vite origin outside production, and `BETTER_AUTH_SECRET`
 * should be at least 32 high-entropy characters.
 * `AUTH_SMTP_URL` enables outbound magic-link email and `AUTH_EMAIL_FROM`
 * controls its sender. `BETTER_AUTH_PASSKEY_RP_ID` overrides the passkey
 * relying-party id when the public frontend uses a parent or sibling host of
 * `BETTER_AUTH_URL`. Outside production, missing SMTP falls back to logging
 * one-time links for local development; production requires SMTP unless
 * `AUTH_ALLOW_CONSOLE_MAGIC_LINKS=true` explicitly accepts that credential
 * exposure. `WORKER_BACKEND` is `local` or `devin-acp`; the default is `local`.
 * Secret values are returned in the config object but never printed.
 */
export const loadServerConfig = (
  env: NodeJS.ProcessEnv = process.env
): ServerConfig => {
  const devinOrgId = env.DEVIN_ORG_ID
  const backendEnv = env.WORKER_BACKEND
  const workerBackend: WorkerBackend =
    backendEnv === "devin-acp" ? "devin-acp" : "local"

  const port = positiveInt(env.PORT, 3000)
  const configuredTrustedOrigins = trustedOrigins(
    env.BETTER_AUTH_TRUSTED_ORIGINS
  )

  return {
    port,
    databaseUrl:
      env.DATABASE_URL !== undefined && env.DATABASE_URL.length > 0
        ? env.DATABASE_URL
        : undefined,
    pgliteDir:
      env.DSTAG_PGLITE_DIR !== undefined && env.DSTAG_PGLITE_DIR.length > 0
        ? env.DSTAG_PGLITE_DIR
        : undefined,
    betterAuth: {
      secret:
        env.BETTER_AUTH_SECRET !== undefined &&
        env.BETTER_AUTH_SECRET.length > 0
          ? env.BETTER_AUTH_SECRET
          : undefined,
      baseURL: env.BETTER_AUTH_URL ?? `http://localhost:${port}`,
      trustedOrigins:
        configuredTrustedOrigins.length > 0
          ? configuredTrustedOrigins
          : env.NODE_ENV === "production"
            ? []
            : ["http://localhost:5173"],
      email: {
        from: env.AUTH_EMAIL_FROM ?? "DS Chat <no-reply@localhost>",
        smtpUrl:
          env.AUTH_SMTP_URL !== undefined && env.AUTH_SMTP_URL.length > 0
            ? env.AUTH_SMTP_URL
            : undefined,
        consoleFallback:
          env.AUTH_ALLOW_CONSOLE_MAGIC_LINKS === "true" ||
          env.NODE_ENV !== "production"
      },
      passkey: {
        rpId:
          env.BETTER_AUTH_PASSKEY_RP_ID !== undefined &&
          env.BETTER_AUTH_PASSKEY_RP_ID.length > 0
            ? env.BETTER_AUTH_PASSKEY_RP_ID
            : undefined
      }
    },
    journalDir:
      env.ROUTER_JOURNAL_DIR ?? resolve(process.cwd(), ".dstag/journals"),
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
        : undefined
  }
}
