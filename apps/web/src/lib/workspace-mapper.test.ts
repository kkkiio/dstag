import { describe, expect, it } from "vitest"

import { actors, resolveActor } from "../data/chat.js"
import type { WorkspaceDto } from "./api.js"
import { formatCreatedAtLabel, mapWorkspace } from "./workspace-mapper.js"

const NOW = new Date("2026-06-15T12:00:00")

function makeDto(): WorkspaceDto {
  return {
    channels: [
      {
        id: "general",
        name: "general",
        topic: "Team coordination",
        privacy: "public",
        memberCount: 12,
        unreadCount: 3,
        mentionCount: 1,
        sourceLabels: ["web-chat"]
      }
    ],
    threadsByChannel: {
      general: [
        {
          id: "thread-1",
          channelId: "general",
          sourceLabel: "web-chat",
          status: "active",
          root: {
            id: "trg-1",
            channelId: "general",
            threadId: "thread-1",
            authorId: "worker-agent-7",
            createdAt: "2026-06-15T09:14:00Z",
            body: "Picked up the task",
            kind: "assignment",
            domainRefs: { ticketId: "T-184" }
          },
          replies: [
            {
              id: "trg-2",
              channelId: "general",
              threadId: "thread-1",
              authorId: "you",
              createdAt: "2026-06-14T18:30:00Z",
              body: "Thanks",
              kind: "trigger",
              approval: {
                id: "approval-1",
                title: "Approve",
                summary: "Run the thing",
                risk: "low",
                actions: ["do it"],
                expiresIn: "5 minutes",
                mandateScope: "scope",
                ticketId: "T-184",
                assignmentId: "asg-1",
                status: "pending"
              }
            }
          ],
          subscriberTicketIds: ["T-184"]
        }
      ]
    },
    agentSessions: [
      {
        id: "session-1",
        channelId: "general",
        displayName: "DS",
        role: "router",
        status: "running",
        summary: "Routing",
        currentAssignmentId: "asg-1"
      }
    ],
    assignments: [
      {
        id: "asg-1",
        ticketId: "T-184",
        ticketTitle: "Filter duplicates",
        agentSessionId: "session-1",
        channelId: "general",
        threadId: "thread-1",
        state: "running",
        reportState: "progress",
        reportSummary: "Half done",
        mandateScope: "read-only"
      }
    ]
  }
}

describe("formatCreatedAtLabel", () => {
  it("formats same-day timestamps as a time", () => {
    expect(formatCreatedAtLabel("2026-06-15T09:14:00", NOW)).toMatch(/9:14/)
  })

  it("formats previous-day timestamps as yesterday", () => {
    expect(formatCreatedAtLabel("2026-06-14T23:30:00", NOW)).toContain(
      "Yesterday"
    )
  })

  it("formats older timestamps with a date and time", () => {
    const label = formatCreatedAtLabel("2026-05-01T08:00:00", NOW)
    expect(label).toContain("May")
    expect(label).toContain("1")
  })

  it("falls back to the raw value when the timestamp is invalid", () => {
    expect(formatCreatedAtLabel("not-a-date", NOW)).toBe("not-a-date")
  })
})

describe("mapWorkspace", () => {
  it("maps all dto collections into the view model", () => {
    const view = mapWorkspace(makeDto(), NOW)

    expect(view.channels).toHaveLength(1)
    expect(view.channels[0]).toMatchObject({
      id: "general",
      unreadCount: 3,
      mentionCount: 1
    })
    expect(view.agentSessions[0]?.currentAssignmentId).toBe("asg-1")
    expect(view.assignments[0]?.reportSummary).toBe("Half done")

    const thread = view.threadsByChannel.general?.[0]
    expect(thread?.root.createdAtLabel).toBeTruthy()
    expect(thread?.replies[0]?.approval?.status).toBe("pending")
    expect(thread?.subscriberTicketIds).toEqual(["T-184"])
  })

  it("defaults optional assignment fields", () => {
    const dto = makeDto()
    dto.assignments[0]!.reportSummary = undefined
    dto.assignments[0]!.mandateScope = undefined

    const view = mapWorkspace(dto, NOW)
    expect(view.assignments[0]?.reportSummary).toBe("")
    expect(view.assignments[0]?.mandateScope).toBe("")
  })

  it("tolerates missing collections", () => {
    const view = mapWorkspace(
      {
        channels: [],
        threadsByChannel: {},
        agentSessions: [],
        assignments: []
      },
      NOW
    )
    expect(view.channels).toEqual([])
    expect(view.threadsByChannel).toEqual({})
  })
})

describe("resolveActor", () => {
  it("returns directory actors for known ids", () => {
    expect(resolveActor("you", actors).name).toBe("Ziheng Xie")
    expect(resolveActor("router", actors).kind).toBe("agent")
  })

  it("derives a stable agent actor for unknown agent-like ids", () => {
    const first = resolveActor("worker-agent-7", actors)
    const second = resolveActor("worker-agent-7", actors)

    expect(first.kind).toBe("agent")
    expect(first.name).toBe("Worker Agent")
    expect(first.initials).toBe("WA")
    expect(first.color).toBe(second.color)
  })

  it("derives a member actor for unknown human-like ids", () => {
    const actor = resolveActor("maya-chen", actors)
    expect(actor.kind).toBe("human")
    expect(actor.name).toBe("Maya Chen")
    expect(actor.initials).toBe("MC")
  })

  it("handles ids without separators", () => {
    const actor = resolveActor("frank", actors)
    expect(actor.name).toBe("Frank")
    expect(actor.initials).toBe("FR")
  })
})
