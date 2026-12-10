export type UserStatus = "online" | "away" | "dnd" | "offline"

export interface User {
  id: string
  name: string
  handle: string
  initials: string
  color: string
  role: string
  status: UserStatus
  bot?: boolean
}

export interface Channel {
  id: string
  name: string
  topic: string
  private?: boolean
  unread?: number
  mentions?: number
  members: number
}

export interface Reaction {
  emoji: string
  count: number
  active?: boolean
}

export interface ApprovalDetails {
  title: string
  summary: string
  risk: "low" | "medium" | "high"
  actions: string[]
  expiresIn: string
}

export interface ChatMessage {
  id: string
  channelId: string
  authorId: string
  timestamp: string
  text: string
  edited?: boolean
  reactions?: Reaction[]
  replies?: ChatMessage[]
  kind?: "message" | "approval"
  approval?: ApprovalDetails
}

export const users = {
  you: {
    id: "you",
    name: "Ziheng Xie",
    handle: "ziheng",
    initials: "ZX",
    color: "bg-emerald-600",
    role: "Workspace owner",
    status: "online"
  },
  maya: {
    id: "maya",
    name: "Maya Chen",
    handle: "maya",
    initials: "MC",
    color: "bg-sky-600",
    role: "Product engineer",
    status: "online"
  },
  sam: {
    id: "sam",
    name: "Sam Rivera",
    handle: "sam",
    initials: "SR",
    color: "bg-orange-600",
    role: "Infrastructure",
    status: "away"
  },
  router: {
    id: "router",
    name: "Router",
    handle: "router",
    initials: "RT",
    color: "bg-violet-600",
    role: "Trigger routing agent",
    status: "online",
    bot: true
  },
  devin: {
    id: "devin",
    name: "Devin",
    handle: "devin",
    initials: "DV",
    color: "bg-slate-700",
    role: "Worker agent",
    status: "online",
    bot: true
  },
  evaluator: {
    id: "evaluator",
    name: "Evaluator",
    handle: "evaluator",
    initials: "EV",
    color: "bg-fuchsia-700",
    role: "Eval agent",
    status: "dnd",
    bot: true
  }
} satisfies Record<string, User>

export const channels: Channel[] = [
  {
    id: "general",
    name: "general",
    topic: "Team-wide coordination and agent supervision",
    unread: 3,
    mentions: 1,
    members: 12
  },
  {
    id: "agents",
    name: "agents",
    topic: "Agent operations, approvals, and worker status",
    unread: 8,
    mentions: 2,
    members: 7
  },
  {
    id: "incidents",
    name: "incidents",
    topic: "Production incidents and escalation",
    members: 9
  },
  {
    id: "design",
    name: "design",
    topic: "Product and interface design",
    members: 5
  },
  {
    id: "deployments",
    name: "deployments",
    topic: "Release coordination",
    private: true,
    unread: 2,
    members: 4
  }
]

export const directMessages: User[] = [
  users.devin,
  users.router,
  users.maya,
  users.sam
]

export const initialMessages: Record<string, ChatMessage[]> = {
  general: [
    {
      id: "m-100",
      channelId: "general",
      authorId: "maya",
      timestamp: "9:12 AM",
      text: "Morning — the deploy webhook fired twice overnight. Can someone check whether this is a source configuration issue or a real retry storm?",
      reactions: [
        { emoji: "👀", count: 2 },
        { emoji: "✅", count: 1, active: true }
      ]
    },
    {
      id: "m-101",
      channelId: "general",
      authorId: "router",
      timestamp: "9:14 AM",
      text: "I grouped 7 related triggers into the current deployment thread. Preliminary routing decision: needs eval before opening a worker ticket.",
      reactions: [{ emoji: "🤖", count: 3 }],
      replies: [
        {
          id: "m-101-r1",
          channelId: "general",
          authorId: "you",
          timestamp: "9:18 AM",
          text: "Please include the webhook delivery ids in the eval packet."
        },
        {
          id: "m-101-r2",
          channelId: "general",
          authorId: "router",
          timestamp: "9:19 AM",
          text: "Added. The eval input now includes delivery ids, source checksums, and the previous deploy decision."
        }
      ]
    },
    {
      id: "m-102",
      channelId: "general",
      authorId: "evaluator",
      timestamp: "9:21 AM",
      text: "Eval complete. Confidence is high that this is a duplicate delivery caused by the source retry policy. Recommended action: update filter policy before delegating remediation.",
      edited: true
    },
    {
      id: "m-103",
      channelId: "general",
      authorId: "devin",
      timestamp: "9:24 AM",
      text: "I can prepare the remediation, but this changes production-adjacent source behavior. Requesting approval before execution.",
      kind: "approval",
      approval: {
        title: "Approve source filter update",
        summary:
          "Create a deterministic filter policy for duplicate webhook deliveries, then verify it against the last 50 triggers.",
        risk: "medium",
        actions: [
          "Read source delivery logs",
          "Update FilterPolicy configuration",
          "Run replay verification"
        ],
        expiresIn: "18 minutes"
      },
      reactions: [{ emoji: "⚠️", count: 1 }],
      replies: [
        {
          id: "m-103-r1",
          channelId: "general",
          authorId: "sam",
          timestamp: "9:26 AM",
          text: "Can we scope it to only the deploy source first?"
        },
        {
          id: "m-103-r2",
          channelId: "general",
          authorId: "devin",
          timestamp: "9:27 AM",
          text: "Yes. I narrowed the mandate to the deployment source and excluded all product webhook sources."
        },
        {
          id: "m-103-r3",
          channelId: "general",
          authorId: "you",
          timestamp: "9:29 AM",
          text: "Approved with that narrower scope."
        }
      ]
    },
    {
      id: "m-104",
      channelId: "general",
      authorId: "sam",
      timestamp: "9:31 AM",
      text: "Narrow scope sounds right. I’ll watch the deploy stream while the replay verification runs."
    }
  ],
  agents: [
    {
      id: "a-100",
      channelId: "agents",
      authorId: "devin",
      timestamp: "8:42 AM",
      text: "Worker session started for T-184. Current phase: collecting source context.",
      reactions: [{ emoji: "🟢", count: 2 }]
    },
    {
      id: "a-101",
      channelId: "agents",
      authorId: "router",
      timestamp: "8:44 AM",
      text: "Ticket T-184 is subscribed to this thread and the deployments source thread. Updates will be mirrored here.",
      replies: [
        {
          id: "a-101-r1",
          channelId: "agents",
          authorId: "evaluator",
          timestamp: "8:47 AM",
          text: "Decision recorded: proceed with constrained worker mandate."
        }
      ]
    },
    {
      id: "a-102",
      channelId: "agents",
      authorId: "you",
      timestamp: "8:51 AM",
      text: "Please surface any approval requests in #general as well. Humans should not need to monitor this channel continuously."
    }
  ],
  incidents: [
    {
      id: "i-100",
      channelId: "incidents",
      authorId: "sam",
      timestamp: "7:58 AM",
      text: "No active incident. The overnight webhook retry burst is being tracked in #general."
    }
  ],
  design: [
    {
      id: "d-100",
      channelId: "design",
      authorId: "maya",
      timestamp: "Yesterday",
      text: "For the MVP, I think we should keep the Slack shell familiar, then make agent state visible through small metadata rather than redesigning the whole chat model.",
      reactions: [
        { emoji: "💯", count: 4 },
        { emoji: "🎨", count: 1 }
      ]
    }
  ],
  deployments: [
    {
      id: "p-100",
      channelId: "deployments",
      authorId: "router",
      timestamp: "8:05 AM",
      text: "Deploy source connected. 3 triggers are waiting for batch evaluation."
    }
  ]
}
