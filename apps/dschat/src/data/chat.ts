import type {
  ActorView,
  AgentSessionView,
  AssignmentView,
  ChannelView,
  ThreadView,
  WorkspaceViewModel
} from "../types/workspace.js"

export const actors = {
  you: {
    id: "you",
    name: "Ziheng Xie",
    handle: "ziheng",
    initials: "ZX",
    color: "bg-emerald-600",
    role: "Workspace owner",
    status: "online",
    kind: "human"
  },
  maya: {
    id: "maya",
    name: "Maya Chen",
    handle: "maya",
    initials: "MC",
    color: "bg-sky-600",
    role: "Product engineer",
    status: "online",
    kind: "human"
  },
  sam: {
    id: "sam",
    name: "Sam Rivera",
    handle: "sam",
    initials: "SR",
    color: "bg-orange-600",
    role: "Infrastructure",
    status: "away",
    kind: "human"
  },
  router: {
    id: "router",
    name: "Router",
    handle: "router",
    initials: "RT",
    color: "bg-violet-600",
    role: "Routing agent",
    status: "online",
    kind: "agent"
  },
  devin: {
    id: "devin",
    name: "Devin",
    handle: "devin",
    initials: "DV",
    color: "bg-slate-700",
    role: "Worker agent",
    status: "online",
    kind: "agent"
  },
  evaluator: {
    id: "evaluator",
    name: "Triage",
    handle: "triage",
    initials: "TR",
    color: "bg-fuchsia-700",
    role: "Automated review",
    status: "dnd",
    kind: "system"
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

const agentIdPattern =
  /(^|[^a-z0-9])(ds|agent|router|devin|worker|watchdog|bot)([^a-z0-9]|$)/i
const systemIdPattern = /(system|triage|eval|webhook|bridge|plane)/i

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
  const kind = agentIdPattern.test(authorId)
    ? "agent"
    : systemIdPattern.test(authorId)
      ? "system"
      : "human"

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

export const channels: ChannelView[] = [
  {
    id: "general",
    name: "general",
    topic: "Team-wide coordination and agent supervision",
    privacy: "public",
    memberCount: 12,
    unreadCount: 0,
    mentionCount: 0,
    sourceLabels: ["dschat", "deploy-webhook"]
  },
  {
    id: "agents",
    name: "agents",
    topic: "Agent operations and approvals",
    privacy: "public",
    memberCount: 7,
    unreadCount: 4,
    mentionCount: 1,
    sourceLabels: ["control-plane"]
  },
  {
    id: "incidents",
    name: "incidents",
    topic: "Production incidents and escalation",
    privacy: "public",
    memberCount: 9,
    unreadCount: 0,
    mentionCount: 0,
    sourceLabels: ["incident-bridge"]
  },
  {
    id: "design",
    name: "design",
    topic: "Product and interface design",
    privacy: "public",
    memberCount: 5,
    unreadCount: 0,
    mentionCount: 0,
    sourceLabels: ["dschat"]
  },
  {
    id: "deployments",
    name: "deployments",
    topic: "Release coordination and deploy automation",
    privacy: "private",
    memberCount: 4,
    unreadCount: 2,
    mentionCount: 0,
    sourceLabels: ["deploy-webhook"]
  }
]

export const agentSessions: AgentSessionView[] = [
  {
    id: "session-router-general",
    channelId: "general",
    displayName: "Router",
    role: "router",
    status: "running",
    summary: "Batching deployment events for review"
  },
  {
    id: "session-worker-filter",
    channelId: "general",
    displayName: "Devin",
    role: "worker",
    status: "waiting",
    summary: "Waiting on approval for T-184",
    currentAssignmentId: "asg-t184"
  },
  {
    id: "session-worker-replay",
    channelId: "agents",
    displayName: "Devin Replay",
    role: "worker",
    status: "running",
    summary: "Replaying deployment events for T-183",
    currentAssignmentId: "asg-t183"
  },
  {
    id: "session-watchdog-general",
    channelId: "general",
    displayName: "Watchdog",
    role: "watchdog",
    status: "idle",
    summary: "All sessions healthy"
  }
]

export const assignments: AssignmentView[] = [
  {
    id: "asg-t184",
    ticketId: "T-184",
    ticketTitle: "Filter duplicate deploy webhook deliveries",
    agentSessionId: "session-worker-filter",
    channelId: "general",
    threadId: "thread-filter-policy-approval",
    state: "pending",
    reportState: "waiting",
    reportSummary: "Waiting for approval",
    mandateScope: "Deployment source only; no product webhook sources"
  },
  {
    id: "asg-t183",
    ticketId: "T-183",
    ticketTitle: "Replay verification for deploy event batch",
    agentSessionId: "session-worker-replay",
    channelId: "agents",
    threadId: "thread-replay-verification",
    state: "running",
    reportState: "progress",
    reportSummary: "42 of 50 deploy events replayed",
    mandateScope: "Read-only replay of deployment history"
  }
]

export const threadsByChannel: Record<string, ThreadView[]> = {
  general: [
    {
      id: "thread-webhook-retry-triage",
      channelId: "general",
      sourceLabel: "deploy-webhook",
      status: "active",
      root: {
        id: "trg-deploy-100",
        channelId: "general",
        threadId: "thread-webhook-retry-triage",
        authorId: "maya",
        createdAtLabel: "9:12 AM",
        body: "Morning — the deploy webhook fired twice overnight. Can someone check whether this is a source configuration issue or a real retry storm?",
        kind: "trigger",
        sourceLabel: "deploy-webhook",
        domainRefs: {
          sourceId: "deploy-webhook"
        },
        reactions: [
          { emoji: "👀", count: 2 },
          { emoji: "✅", count: 1, active: true }
        ]
      },
      replies: [],
      subscriberTicketIds: []
    },
    {
      id: "thread-eval-92",
      channelId: "general",
      sourceLabel: "deploy-webhook",
      status: "active",
      root: {
        id: "trg-router-eval-92",
        channelId: "general",
        threadId: "thread-eval-92",
        authorId: "router",
        createdAtLabel: "9:14 AM",
        body: "I grouped 7 related deployment events into a retry batch. I'll review them before opening a worker task.",
        kind: "eval",
        sourceLabel: "deploy-webhook",
        domainRefs: {
          sourceId: "deploy-webhook",
          evalId: "EV-92"
        },
        reactions: [{ emoji: "🤖", count: 3 }]
      },
      replies: [
        {
          id: "trg-eval-92-input",
          channelId: "general",
          threadId: "thread-eval-92",
          authorId: "you",
          createdAtLabel: "9:18 AM",
          body: "Please include the webhook delivery ids in the review.",
          kind: "trigger",
          sourceLabel: "dschat"
        },
        {
          id: "out-eval-92-context",
          channelId: "general",
          threadId: "thread-eval-92",
          authorId: "router",
          createdAtLabel: "9:19 AM",
          body: "Added — the review now includes delivery ids, checksums, and the previous deployment outcome.",
          kind: "outbox",
          sourceLabel: "dschat",
          domainRefs: {
            evalId: "EV-92",
            outboxId: "OB-311"
          }
        }
      ],
      subscriberTicketIds: []
    },
    {
      id: "thread-decision-41",
      channelId: "general",
      sourceLabel: "deploy-webhook",
      status: "active",
      root: {
        id: "trg-decision-41",
        channelId: "general",
        threadId: "thread-decision-41",
        authorId: "evaluator",
        createdAtLabel: "9:21 AM",
        body: "Verdict: high confidence this is duplicate delivery caused by the source retry policy. Recommended: update the filter policy before delegating remediation.",
        kind: "decision",
        sourceLabel: "deploy-webhook",
        domainRefs: {
          evalId: "EV-92",
          decisionId: "DEC-41"
        }
      },
      replies: [],
      subscriberTicketIds: ["T-184"]
    },
    {
      id: "thread-filter-policy-approval",
      channelId: "general",
      sourceLabel: "deploy-webhook",
      status: "active",
      root: {
        id: "trg-mandate-19",
        channelId: "general",
        threadId: "thread-filter-policy-approval",
        authorId: "devin",
        createdAtLabel: "9:24 AM",
        body: "I can prepare the remediation, but it changes production-adjacent source behavior. Requesting approval before execution.",
        kind: "mandate",
        sourceLabel: "deploy-webhook",
        domainRefs: {
          mandateId: "M-19",
          ticketId: "T-184",
          assignmentId: "asg-t184"
        },
        approval: {
          id: "approval-m-19",
          title: "Approve source filter update",
          summary:
            "Create a filter rule for duplicate webhook deliveries, then verify it against the last 50 deployment events.",
          risk: "medium",
          actions: [
            "Read source delivery logs",
            "Update filter configuration",
            "Run replay verification"
          ],
          expiresIn: "18 minutes",
          mandateScope: "Deployment source only; no product webhook sources",
          ticketId: "T-184",
          assignmentId: "asg-t184",
          status: "pending"
        },
        reactions: [{ emoji: "⚠️", count: 1 }]
      },
      replies: [
        {
          id: "trg-scope-question",
          channelId: "general",
          threadId: "thread-filter-policy-approval",
          authorId: "sam",
          createdAtLabel: "9:26 AM",
          body: "Can we scope it to only the deploy source first?",
          kind: "trigger",
          sourceLabel: "dschat"
        },
        {
          id: "out-scope-narrowed",
          channelId: "general",
          threadId: "thread-filter-policy-approval",
          authorId: "devin",
          createdAtLabel: "9:27 AM",
          body: "Yes — I narrowed the request to the deployment source and excluded all product webhook sources.",
          kind: "outbox",
          sourceLabel: "dschat",
          domainRefs: {
            mandateId: "M-19",
            ticketId: "T-184"
          }
        }
      ],
      subscriberTicketIds: ["T-184"]
    },
    {
      id: "thread-deploy-watch",
      channelId: "general",
      sourceLabel: "dschat",
      status: "active",
      root: {
        id: "trg-deploy-watch",
        channelId: "general",
        threadId: "thread-deploy-watch",
        authorId: "sam",
        createdAtLabel: "9:31 AM",
        body: "Narrow scope sounds right. I’ll watch the deploy stream while replay verification runs.",
        kind: "trigger",
        sourceLabel: "dschat"
      },
      replies: [],
      subscriberTicketIds: []
    }
  ],
  agents: [
    {
      id: "thread-t184-status",
      channelId: "agents",
      sourceLabel: "control-plane",
      status: "active",
      root: {
        id: "trg-assignment-t184",
        channelId: "agents",
        threadId: "thread-t184-status",
        authorId: "devin",
        createdAtLabel: "8:42 AM",
        body: "Picked up T-184. Waiting on approval before making any changes.",
        kind: "assignment",
        sourceLabel: "control-plane",
        domainRefs: {
          ticketId: "T-184",
          assignmentId: "asg-t184"
        },
        reactions: [{ emoji: "🟡", count: 2 }]
      },
      replies: [
        {
          id: "out-t184-subscription",
          channelId: "agents",
          threadId: "thread-t184-status",
          authorId: "router",
          createdAtLabel: "8:44 AM",
          body: "Status updates for T-184 will be mirrored here and in the deployment thread.",
          kind: "outbox",
          sourceLabel: "control-plane",
          domainRefs: {
            ticketId: "T-184",
            outboxId: "OB-298"
          }
        }
      ],
      subscriberTicketIds: ["T-184"]
    },
    {
      id: "thread-replay-verification",
      channelId: "agents",
      sourceLabel: "control-plane",
      status: "active",
      root: {
        id: "trg-assignment-t183",
        channelId: "agents",
        threadId: "thread-replay-verification",
        authorId: "devin",
        createdAtLabel: "8:56 AM",
        body: "Running read-only replay verification for T-183. 42 of 50 deployment events replayed — no source configuration changed.",
        kind: "assignment",
        sourceLabel: "control-plane",
        domainRefs: {
          ticketId: "T-183",
          assignmentId: "asg-t183"
        }
      },
      replies: [
        {
          id: "out-t183-progress",
          channelId: "agents",
          threadId: "thread-replay-verification",
          authorId: "router",
          createdAtLabel: "9:03 AM",
          body: "Progress noted. The replay results will feed into the T-184 review once it's approved.",
          kind: "outbox",
          sourceLabel: "control-plane",
          domainRefs: {
            ticketId: "T-183",
            evalId: "EV-93"
          }
        }
      ],
      subscriberTicketIds: ["T-183", "T-184"]
    },
    {
      id: "thread-approval-visibility",
      channelId: "agents",
      sourceLabel: "dschat",
      status: "active",
      root: {
        id: "trg-approval-visibility",
        channelId: "agents",
        threadId: "thread-approval-visibility",
        authorId: "you",
        createdAtLabel: "8:51 AM",
        body: "Can we surface approval requests in #general too? I don't want to watch this channel all day.",
        kind: "trigger",
        sourceLabel: "dschat"
      },
      replies: [],
      subscriberTicketIds: []
    }
  ],
  incidents: [
    {
      id: "thread-incident-quiet",
      channelId: "incidents",
      sourceLabel: "incident-bridge",
      status: "active",
      root: {
        id: "trg-incident-quiet",
        channelId: "incidents",
        threadId: "thread-incident-quiet",
        authorId: "sam",
        createdAtLabel: "7:58 AM",
        body: "No active incident. The overnight webhook retry burst is being tracked in #general.",
        kind: "trigger",
        sourceLabel: "dschat"
      },
      replies: [],
      subscriberTicketIds: []
    }
  ],
  design: [
    {
      id: "thread-mvp-shape",
      channelId: "design",
      sourceLabel: "dschat",
      status: "active",
      root: {
        id: "trg-mvp-shape",
        channelId: "design",
        threadId: "thread-mvp-shape",
        authorId: "maya",
        createdAtLabel: "Yesterday",
        body: "Keep the chat shell familiar — agent state should show up as small metadata, not a redesign of the whole interaction model.",
        kind: "trigger",
        sourceLabel: "dschat",
        reactions: [
          { emoji: "💯", count: 4 },
          { emoji: "🎨", count: 1 }
        ]
      },
      replies: [],
      subscriberTicketIds: []
    }
  ],
  deployments: [
    {
      id: "thread-deploy-source",
      channelId: "deployments",
      sourceLabel: "deploy-webhook",
      status: "active",
      root: {
        id: "trg-deploy-source",
        channelId: "deployments",
        threadId: "thread-deploy-source",
        authorId: "router",
        createdAtLabel: "8:05 AM",
        body: "Deploy source connected. 3 events are waiting for review.",
        kind: "eval",
        sourceLabel: "deploy-webhook",
        domainRefs: {
          sourceId: "deploy-webhook",
          evalId: "EV-91"
        }
      },
      replies: [],
      subscriberTicketIds: []
    }
  ]
}

export const initialWorkspace: WorkspaceViewModel = {
  channels,
  threadsByChannel,
  agentSessions,
  assignments
}
