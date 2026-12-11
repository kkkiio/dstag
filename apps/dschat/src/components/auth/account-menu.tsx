import { useState } from "react"
import { KeyRound, LoaderCircle, LogOut, Trash2 } from "lucide-react"

import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { authClient } from "@/lib/auth-client"
import type { CurrentUser } from "@/types/auth"

function initials(name: string, email: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length > 1) {
    return `${words[0]![0]}${words.at(-1)![0]}`.toUpperCase()
  }
  return (words[0] ?? email).slice(0, 2).toUpperCase()
}

/** Account menu with passkey enrollment, passkey removal, and sign-out. */
export function AccountMenu({ user }: { user: CurrentUser }) {
  const displayName = user.name.trim() || user.email.split("@")[0]!
  const passkeys = authClient.useListPasskeys()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function addPasskey() {
    setPending(true)
    setError(null)
    try {
      const result = await authClient.passkey.addPasskey({
        name: "This device"
      })
      if (result.error)
        setError(result.error.message ?? "Could not add passkey")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add passkey")
    } finally {
      setPending(false)
    }
  }

  async function deletePasskey(id: string) {
    setPending(true)
    setError(null)
    try {
      const result = await authClient.passkey.deletePasskey({ id })
      if (result.error) {
        setError(result.error.message ?? "Could not delete passkey")
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not delete passkey"
      )
    } finally {
      setPending(false)
    }
  }

  async function signOut() {
    setPending(true)
    setError(null)
    try {
      await authClient.signOut()
    } finally {
      setPending(false)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="rounded-full outline-none ring-white/50 transition focus-visible:ring-2"
          aria-label={`Account menu for ${user.email}`}
        >
          <Avatar className="size-9">
            <AvatarFallback className="bg-emerald-600 text-xs font-semibold text-white">
              {initials(displayName, user.email)}
            </AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end" className="w-72">
        <DropdownMenuLabel className="space-y-0.5">
          <div className="truncate text-sm font-semibold text-foreground">
            {displayName}
          </div>
          <div className="truncate text-xs">{user.email}</div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={pending} onSelect={() => void addPasskey()}>
          {pending ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <KeyRound className="size-4" />
          )}
          Add passkey for this device
        </DropdownMenuItem>
        <div className="px-1.5 py-1">
          <div className="mb-1 text-xs font-medium text-muted-foreground">
            Passkeys
          </div>
          {passkeys.isPending ? (
            <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
              <LoaderCircle className="size-3 animate-spin" /> Loading…
            </div>
          ) : passkeys.data?.length ? (
            <div className="space-y-1">
              {passkeys.data.map((passkey) => (
                <div
                  key={passkey.id}
                  className="flex items-center gap-2 rounded-md px-1 py-1 text-xs"
                >
                  <KeyRound className="size-3.5 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    {passkey.name ?? "Unnamed passkey"}
                  </span>
                  <button
                    type="button"
                    disabled={pending}
                    className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                    aria-label={`Delete ${passkey.name ?? "passkey"}`}
                    onClick={() => void deletePasskey(passkey.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-1 text-xs text-muted-foreground">
              No passkeys registered yet.
            </div>
          )}
        </div>
        {error ? (
          <div className="mx-1.5 mb-1 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            {error}
          </div>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={pending} onSelect={() => void signOut()}>
          <LogOut className="size-4" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
