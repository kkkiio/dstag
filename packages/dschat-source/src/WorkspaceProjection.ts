import {
  channelSettingsFromConfig,
  type ChannelDto,
  type ConversationItemDto,
  type ThreadAgentDetailDto,
  type ThreadDto,
  type WorkspaceDto
} from "@dstag/control-plane"
import { Context, Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"

const routerAuthor = "ds"

interface ChannelRow {
  readonly id: string
  readonly name: string
  readonly config: Record<string, unknown>
  readonly member_count: number
}

interface ThreadRow {
  readonly id: string
  readonly source_id: string
  readonly channel_id: string
  readonly status: string
}

interface TriggerRow {
  readonly id: string
  readonly thread_id: string
  readonly actor: string | null
  readonly occurred_at: Date
  readonly content_snapshot: string
}

interface TicketRow {
  readonly id: string
  readonly decision_id: string
  readonly origin_thread_id: string
  readonly title: string
}

interface AssignmentRow {
  readonly id: string
  readonly ticket_id: string
  readonly state: string
  readonly report_state: string | null
  readonly report_summary: string | null
  readonly created_at: Date
  readonly started_at: Date | null
  readonly ended_at: Date | null
}

interface DecisionRow {
  readonly id: string
  readonly thread_id: string
  readonly kind: string
  readonly reason: unknown
  readonly decided_at: Date
}

interface OutboxRow {
  readonly id: string
  readonly thread_id: string
  readonly content: string
  readonly created_at: Date
}

interface ReactionRow {
  readonly item_kind: "trigger" | "outbox"
  readonly item_id: string
  readonly emoji: string
  readonly count: number
  readonly active: boolean
}

const toIso = (value: Date | string | null | undefined): string =>
  value === null || value === undefined
    ? new Date(0).toISOString()
    : value instanceof Date
      ? value.toISOString()
      : new Date(value).toISOString()

const kindOrder: Record<ConversationItemDto["kind"], number> = {
  trigger: 0,
  outbox: 1
}

const sortItems = (items: Array<ConversationItemDto>) =>
  [...items].sort((a, b) => {
    const byTime = a.createdAt.localeCompare(b.createdAt)
    if (byTime !== 0) return byTime
    const byKind = kindOrder[a.kind] - kindOrder[b.kind]
    return byKind !== 0 ? byKind : a.id.localeCompare(b.id)
  })

const firstReason = (reason: unknown): string | undefined =>
  Array.isArray(reason) && typeof reason[0] === "string" ? reason[0] : undefined

const detailSortTime = (assignment: AssignmentRow): string =>
  toIso(assignment.ended_at ?? assignment.started_at ?? assignment.created_at)

const assignmentDetail = (
  assignment: AssignmentRow,
  ticket: TicketRow
): ThreadAgentDetailDto => {
  const summary = assignment.report_summary ?? ""
  const detail = summary.length > 0 ? summary : ticket.title
  const base = {
    id: `assignment-detail-${assignment.id}`,
    createdAt: detailSortTime(assignment),
    detail
  }

  if (assignment.state === "pending") {
    return { ...base, label: "DS queued work", tone: "active" }
  }
  if (assignment.state === "running") {
    return { ...base, label: "DS is working", tone: "active" }
  }
  if (assignment.report_state === "ready") {
    return { ...base, label: "DS finished work", tone: "success" }
  }
  if (assignment.report_state === "failed") {
    return { ...base, label: "Work failed", tone: "error" }
  }
  if (
    assignment.report_state === "blocked" ||
    assignment.report_state === "waiting"
  ) {
    return { ...base, label: "Work is waiting", tone: "warning" }
  }
  return { ...base, label: "Work ended", tone: "neutral" }
}

/**
 * Read-only workspace projection for `GET /api/workspace`.
 *
 * Assembles clean user-facing channels, conversation threads, and optional
 * concise thread agent details directly from control-plane tables. Operational
 * audit and execution internals are not exposed as conversation messages.
 */
export class WorkspaceProjection extends Context.Service<
  WorkspaceProjection,
  {
    workspace(input?: {
      readonly userId?: string
    }): Effect.Effect<WorkspaceDto, SqlError.SqlError>
  }
>()("dstag/dschat-source/WorkspaceProjection") {
  /** WorkspaceProjection layer requiring `SqlClient.SqlClient`. */
  static readonly layer: Layer.Layer<
    WorkspaceProjection,
    never,
    SqlClient.SqlClient
  > = Layer.effect(
    WorkspaceProjection,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      const workspace = Effect.fn("WorkspaceProjection.workspace")(
        function* (input?: { readonly userId?: string }) {
          const userId = input?.userId ?? ""
          const [
            channelRows,
            threadRows,
            triggerRows,
            ticketRows,
            assignmentRows,
            outboxRows,
            decisionRows,
            reactionRows
          ] = yield* Effect.all([
            sql<ChannelRow>`
              SELECT
                c.id::text AS id,
                c.name,
                c.config,
                (SELECT COUNT(*)::int FROM agent_sessions s WHERE s.channel_id = c.id) + 1 AS member_count
              FROM channels c
              ORDER BY c.id
            `,
            sql<ThreadRow>`
              SELECT
                th.id::text AS id,
                th.source_id::text AS source_id,
                s.channel_id::text AS channel_id,
                th.status
              FROM threads th
              JOIN sources s ON s.id = th.source_id
              ORDER BY th.id
            `,
            sql<TriggerRow>`
              SELECT
                tr.id::text AS id,
                tt.thread_id::text AS thread_id,
                tr.actor,
                tr.occurred_at,
                tr.content_snapshot
              FROM trigger_threads tt
              JOIN triggers tr ON tr.id = tt.trigger_id
              ORDER BY tr.occurred_at, tr.id
            `,
            sql<TicketRow>`
              SELECT
                t.id::text AS id,
                t.decision_id::text AS decision_id,
                t.origin_thread_id::text AS origin_thread_id,
                t.title
              FROM tickets t
              ORDER BY t.id
            `,
            sql<AssignmentRow>`
              SELECT
                a.id::text AS id,
                a.ticket_id::text AS ticket_id,
                a.state,
                a.report_state,
                a.report_summary,
                a.created_at,
                a.started_at,
                a.ended_at
              FROM assignments a
              ORDER BY a.id
            `,
            sql<OutboxRow>`
              SELECT
                o.id::text AS id,
                o.thread_id::text AS thread_id,
                o.content,
                o.created_at
              FROM outbox_messages o
              ORDER BY o.id
            `,
            sql<DecisionRow>`
              SELECT
                d.id::text AS id,
                d.thread_id::text AS thread_id,
                d.kind,
                d.reason,
                d.decided_at
              FROM decisions d
              ORDER BY d.decided_at, d.id
            `,
            sql<ReactionRow>`
              SELECT
                item_kind,
                item_id::text AS item_id,
                emoji,
                COUNT(*)::int AS count,
                BOOL_OR(user_id = ${userId}) AS active
              FROM dschat_message_reactions
              GROUP BY item_kind, item_id, emoji
              ORDER BY item_kind, item_id, MIN(created_at), emoji
            `
          ])

          const ticketByDecisionId = new Map(
            ticketRows.map((ticket) => [ticket.decision_id, ticket])
          )
          const settingsByChannel = new Map(
            channelRows.map((channel) => [
              channel.id,
              channelSettingsFromConfig(channel.config)
            ])
          )

          const reactionsByItem = new Map<
            string,
            Array<{
              readonly emoji: string
              readonly count: number
              readonly active: boolean
            }>
          >()
          for (const reaction of reactionRows) {
            const key = `${reaction.item_kind}-${reaction.item_id}`
            const reactions = reactionsByItem.get(key) ?? []
            reactions.push({
              emoji: reaction.emoji,
              count: reaction.count,
              active: reaction.active
            })
            reactionsByItem.set(key, reactions)
          }
          const reactionField = (kind: "trigger" | "outbox", id: string) => {
            const reactions = reactionsByItem.get(`${kind}-${id}`) ?? []
            return reactions.length === 0 ? {} : { reactions }
          }

          const itemsByThread = new Map<string, Array<ConversationItemDto>>()
          const pushItem = (item: ConversationItemDto) => {
            const list = itemsByThread.get(item.threadId) ?? []
            list.push(item)
            itemsByThread.set(item.threadId, list)
          }

          for (const trigger of triggerRows) {
            const thread = threadRows.find((t) => t.id === trigger.thread_id)
            if (thread === undefined) continue
            pushItem({
              id: `trigger-${trigger.id}`,
              channelId: thread.channel_id,
              threadId: trigger.thread_id,
              authorId: trigger.actor ?? "you",
              createdAt: toIso(trigger.occurred_at),
              body: trigger.content_snapshot,
              kind: "trigger",
              ...reactionField("trigger", trigger.id)
            })
          }

          for (const message of outboxRows) {
            const thread = threadRows.find((t) => t.id === message.thread_id)
            if (thread === undefined) continue
            pushItem({
              id: `outbox-${message.id}`,
              channelId: thread.channel_id,
              threadId: message.thread_id,
              authorId: routerAuthor,
              createdAt: toIso(message.created_at),
              body: message.content,
              kind: "outbox",
              ...reactionField("outbox", message.id)
            })
          }

          const detailsByThread = new Map<string, Array<ThreadAgentDetailDto>>()
          const pushDetail = (
            threadId: string,
            detail: ThreadAgentDetailDto
          ) => {
            const details = detailsByThread.get(threadId) ?? []
            details.push(detail)
            detailsByThread.set(threadId, details)
          }

          for (const decision of decisionRows) {
            const ticket = ticketByDecisionId.get(decision.id)
            if (decision.kind === "accept" && ticket !== undefined) {
              const latestAssignment = assignmentRows.findLast(
                (assignment) => assignment.ticket_id === ticket.id
              )
              if (latestAssignment !== undefined) {
                pushDetail(
                  decision.thread_id,
                  assignmentDetail(latestAssignment, ticket)
                )
              } else {
                pushDetail(decision.thread_id, {
                  id: `decision-detail-${decision.id}`,
                  createdAt: toIso(decision.decided_at),
                  label: "DS started work",
                  detail: ticket.title,
                  tone: "active"
                })
              }
              continue
            }

            const reason = firstReason(decision.reason)
            if (decision.kind === "ignore") {
              pushDetail(decision.thread_id, {
                id: `decision-detail-${decision.id}`,
                createdAt: toIso(decision.decided_at),
                label: "DS decided no action was needed",
                ...(reason === undefined ? {} : { detail: reason }),
                tone: "neutral"
              })
            } else if (decision.kind === "unavailable") {
              pushDetail(decision.thread_id, {
                id: `decision-detail-${decision.id}`,
                createdAt: toIso(decision.decided_at),
                label: "DS could not evaluate this yet",
                ...(reason === undefined ? {} : { detail: reason }),
                tone: "warning"
              })
            }
          }

          for (const details of detailsByThread.values()) {
            details.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          }

          const threadsByChannel: Record<string, Array<ThreadDto>> = {}
          for (const thread of threadRows) {
            const items = itemsByThread.get(thread.id) ?? []
            const sorted = sortItems(items)
            const root = sorted.find((item) => item.kind === "trigger")
            if (root === undefined) continue
            const replies = sorted.filter((item) => item !== root)
            const dto = {
              id: thread.id,
              channelId: thread.channel_id,
              status: thread.status as ThreadDto["status"],
              root,
              replies,
              agentDetails:
                settingsByChannel.get(thread.channel_id)?.presentation
                  .agentDetailVisibility === "thread"
                  ? (detailsByThread.get(thread.id) ?? [])
                  : []
            } satisfies ThreadDto
            const list = threadsByChannel[thread.channel_id] ?? []
            list.push(dto)
            threadsByChannel[thread.channel_id] = list
          }

          const channels = channelRows.map((channel) => {
            const config = channel.config
            return {
              id: channel.id,
              name: channel.name,
              topic: typeof config.topic === "string" ? config.topic : "",
              privacy: config.privacy === "private" ? "private" : "public",
              memberCount: channel.member_count,
              unreadCount: 0,
              mentionCount: 0,
              settings: channelSettingsFromConfig(config)
            } satisfies ChannelDto
          })

          return {
            channels,
            threadsByChannel
          } satisfies WorkspaceDto
        }
      )

      return WorkspaceProjection.of({ workspace })
    })
  )
}
