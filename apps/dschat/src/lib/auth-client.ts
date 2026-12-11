import { passkeyClient } from "@better-auth/passkey/client"
import { createAuthClient } from "better-auth/react"
import { magicLinkClient } from "better-auth/client/plugins"

const apiBase = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "")

/**
 * Browser client for DS Chat authentication.
 * Uses the current origin by default so the Vite development proxy can forward
 * `/api/auth/*`; `VITE_API_BASE_URL` selects a separate API origin when needed.
 */
export const authClient = createAuthClient({
  baseURL: apiBase === "" ? undefined : apiBase,
  plugins: [magicLinkClient(), passkeyClient()]
})
