import { useState } from "react"
import type { FormEvent } from "react"
import { KeyRound, LoaderCircle, Mail } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { authClient } from "@/lib/auth-client"

function errorMessage(error: { message?: string | undefined } | null) {
  return error?.message ?? "Authentication failed"
}

/** Email magic-link and passkey sign-in screen for authenticated deployments. */
export function LoginScreen() {
  const [email, setEmail] = useState("")
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<"email" | "passkey" | null>(null)

  async function sendMagicLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending("email")
    setNotice(null)
    setError(null)
    try {
      const result = await authClient.signIn.magicLink({
        email,
        name: email.split("@")[0],
        callbackURL: window.location.origin
      })
      if (result.error) {
        setError(errorMessage(result.error))
      } else {
        setNotice(`A sign-in link was sent to ${email}.`)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send email")
    } finally {
      setPending(null)
    }
  }

  async function signInWithPasskey() {
    setPending("passkey")
    setNotice(null)
    setError(null)
    try {
      const result = await authClient.signIn.passkey()
      if (result.error) setError(errorMessage(result.error))
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Passkey sign-in failed"
      )
    } finally {
      setPending(null)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f8f8f8] px-4 text-foreground">
      <Card className="w-full max-w-md shadow-lg">
        <CardHeader className="space-y-2">
          <div className="flex size-11 items-center justify-center rounded-xl bg-[#350d36] text-sm font-bold text-white">
            DS
          </div>
          <div>
            <CardTitle className="text-2xl font-bold">
              Sign in to DS Chat
            </CardTitle>
            <CardDescription>
              Use a passkey or receive a one-time email link. New email sign-ins
              create an account automatically.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <Button
            type="button"
            className="h-10 w-full"
            disabled={pending !== null}
            onClick={() => void signInWithPasskey()}
          >
            {pending === "passkey" ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <KeyRound className="size-4" />
            )}
            Sign in with a passkey
          </Button>
          <div className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            or use email
            <span className="h-px flex-1 bg-border" />
          </div>
          <form className="space-y-3" onSubmit={sendMagicLink}>
            <label className="space-y-1.5 text-sm font-medium">
              Email address
              <Input
                required
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <Button
              type="submit"
              variant="outline"
              className="h-10 w-full"
              disabled={pending !== null || email.trim() === ""}
            >
              {pending === "email" ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Mail className="size-4" />
              )}
              Email me a sign-in link
            </Button>
          </form>
          {notice ? (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </main>
  )
}
