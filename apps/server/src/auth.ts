import { passkey } from "@better-auth/passkey"
import { betterAuth, type BetterAuthOptions } from "better-auth"
import { magicLink } from "better-auth/plugins"
import nodemailer from "nodemailer"
import type { Pool } from "pg"

/** Configuration for the Better Auth instance. */
export interface BetterAuthConfig {
  readonly pool: Pool
  readonly secret: string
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

/** Authenticated user shape consumed by application handlers. */
export interface AuthSessionUser {
  readonly id: string
  readonly email: string
  readonly name: string
}

/** The parts of a Better Auth instance consumed by this server. */
export interface BetterAuthInstance {
  readonly handler: (request: Request) => Promise<Response>
  readonly options: BetterAuthOptions
  readonly api: {
    readonly getSession: (context: { readonly headers: Headers }) => Promise<{
      readonly user: AuthSessionUser
      readonly session: unknown
    } | null>
  }
}

const sendMagicLinkEmail = async (input: {
  readonly email: string
  readonly url: string
  readonly from: string
  readonly smtpUrl: string
}) => {
  const transporter = nodemailer.createTransport(input.smtpUrl)
  await transporter.sendMail({
    from: input.from,
    to: input.email,
    subject: "Sign in to DS Chat",
    text: [
      "Use this link to sign in to DS Chat:",
      "",
      input.url,
      "",
      "The link expires in five minutes. If you did not request it, you can ignore this email."
    ].join("\n")
  })
}

/**
 * Creates the Better Auth instance used by dschat.
 *
 * Magic links are sent through `AUTH_SMTP_URL` when configured. Without SMTP
 * configuration they are written to the server log when local-development
 * console fallback is enabled; that logged URL is a credential and must not be
 * enabled for a shared deployment.
 * Passkey support derives its relying-party id from `baseURL` unless an
 * explicit relying-party id is configured, and accepts the configured trusted
 * frontend origins.
 */
export const makeBetterAuth = (config: BetterAuthConfig): BetterAuthInstance =>
  betterAuth({
    appName: "DS Chat",
    database: config.pool,
    secret: config.secret,
    baseURL: config.baseURL,
    trustedOrigins: [...config.trustedOrigins],
    plugins: [
      magicLink({
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          if (config.email.smtpUrl !== undefined) {
            await sendMagicLinkEmail({
              email,
              url,
              from: config.email.from,
              smtpUrl: config.email.smtpUrl
            })
            return
          }
          if (config.email.consoleFallback === true) {
            console.log(`[auth:dev] magic link for ${email}: ${url}`)
            return
          }
          throw new Error(
            "AUTH_SMTP_URL is required to send magic-link email in this deployment"
          )
        }
      }),
      passkey({
        rpName: "DS Chat",
        ...(config.passkey?.rpId === undefined
          ? {}
          : { rpID: config.passkey.rpId })
      })
    ]
  })
