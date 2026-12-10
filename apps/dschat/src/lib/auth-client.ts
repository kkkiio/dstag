import { passkeyClient } from "@better-auth/passkey/client"
import { createAuthClient } from "better-auth/client"
import { magicLinkClient } from "better-auth/client/plugins"

/**
 * Browser client for the Better Auth integration spike.
 *
 * The client intentionally uses the current origin so the Vite development
 * proxy can forward `/api/auth/*` to the server. No login interface is wired
 * to this client yet.
 */
export const authClient = createAuthClient({
  plugins: [magicLinkClient(), passkeyClient()]
})
