import { passkey } from "@better-auth/passkey"
import { betterAuth, type BetterAuthOptions } from "better-auth"
import { magicLink } from "better-auth/plugins"
import type { Pool } from "pg"

/** Configuration for the development Better Auth instance. */
export interface BetterAuthConfig {
  readonly pool: Pool
  readonly secret: string
  readonly baseURL: string
  readonly trustedOrigins: ReadonlyArray<string>
}

/** The parts of a Better Auth instance consumed by this server. */
export interface BetterAuthInstance {
  readonly handler: (request: Request) => Promise<Response>
  readonly options: BetterAuthOptions
}

/**
 * Creates the Better Auth instance for the PostgreSQL integration spike.
 *
 * Magic links are written to the server log instead of being emailed. The
 * logged URL contains a credential and is intended only for local development.
 * Passkey support uses Better Auth's default relying-party derivation from
 * `baseURL`.
 */
export const makeBetterAuth = (config: BetterAuthConfig): BetterAuthInstance =>
  betterAuth({
    appName: "dstag",
    database: config.pool,
    secret: config.secret,
    baseURL: config.baseURL,
    trustedOrigins: [...config.trustedOrigins],
    plugins: [
      magicLink({
        sendMagicLink: async ({ email, url }) => {
          console.log(`[better-auth:dev] magic link for ${email}: ${url}`)
        }
      }),
      passkey()
    ]
  })
