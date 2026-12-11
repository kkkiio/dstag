import type { ActorView } from "../types/workspace.js"

export const actors = {
  ds: {
    id: "ds",
    name: "DS",
    handle: "ds",
    initials: "DS",
    color: "bg-violet-600",
    role: "Workspace agent",
    status: "online",
    kind: "agent"
  }
} satisfies Record<string, ActorView>

const actorColors = [
  "bg-emerald-600",
  "bg-sky-600",
  "bg-orange-600",
  "bg-violet-600",
  "bg-slate-700",
  "bg-fuchsia-700",
  "bg-teal-600",
  "bg-rose-600"
]

const agentIdPattern = /(^|[^a-z0-9])(ds|agent|bot)([^a-z0-9]|$)/i

function hashActorId(id: string): number {
  let hash = 0
  for (const char of id) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  }
  return hash
}

/**
 * Resolves an author id to a presentable actor.
 * Known ids come from the local directory; unknown server-side ids are
 * derived deterministically so names, initials, and colors stay stable
 * between renders and polls.
 */
export function resolveActor(
  authorId: string,
  directory: Record<string, ActorView> = actors
): ActorView {
  const known = directory[authorId]
  if (known) return known

  const actorNameSource = authorId.includes("@")
    ? authorId.split("@")[0]!
    : authorId
  const words = actorNameSource
    .split(/[^a-zA-Z0-9]+/)
    .filter((word) => word.length > 0 && !/^\d+$/.test(word))
  const name = words.length
    ? words.map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ")
    : actorNameSource
  const initials =
    words.length > 1
      ? `${words[0]![0]}${words.at(-1)![0]}`.toUpperCase()
      : name.slice(0, 2).toUpperCase()
  const kind = agentIdPattern.test(authorId) ? "agent" : "human"

  return {
    id: authorId,
    name,
    handle: authorId,
    initials,
    color: actorColors[hashActorId(authorId) % actorColors.length]!,
    role: kind === "human" ? "Member" : "Agent",
    status: kind === "human" ? "offline" : "online",
    kind
  }
}
