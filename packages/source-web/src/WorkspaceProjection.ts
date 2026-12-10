import type {
  AgentSessionDto,
  ApprovalDto,
  AssignmentDto,
  ChannelDto,
  ConversationItemDto,
  ThreadDto,
  WorkspaceDto
} from "@ds-tag/control-plane"
import { Context, Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"

const routerAuthor = "router"
const workerAuthor = "devin"

interface ChannelRow {
  readonly id: string
  readonly name: string
  readonly config: Record<string, unknown>
  readonly member_count: number
}

interface SourceRow {
  readonly id: string
  readonly channel_id: string
  readonly type: string
  readonly name: string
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
  readonly source_id: string
  readonly actor: string | null
  readonly occurred_at: Date
  readonly content_snapshot: string
}

interface EvalRow {
  readonly id: string
  readonly thread_id: string
  readonly status: string
  readonly policy_version: string
  readonly started_at: Date
  readonly completed_at: Date | null
  readonly trigger_count: number
}

interface DecisionRow {
  readonly id: string
  readonly eval_id: string
  readonly thread_id: string
  readonly kind: string
  readonly strength: string
  readonly reason: ReadonlyArray<string>
  readonly decided_at: Date
}

interface MandateRow {
  readonly id: string
  readonly decision_id: string
  readonly scope: string
  readonly created_at: Date
}

interface TicketRow {
  readonly id: string
  readonly decision_id: string
  readonly channel_id: string
  readonly origin_thread_id: string
  readonly title: string
}

interface AssignmentRow {
  readonly id: string
  readonly ticket_id: string
  readonly agent_session_id: string | null
  readonly state: string
  readonly report_state: string | null
  readonly report_summary: string | null
  readonly created_at: Date
}

interface SubscriptionRow {
  readonly thread_id: string
  readonly ticket_id: string
}

interface OutboxRow {
  readonly id: string
  readonly thread_id: string
  readonly ticket_id: string | null
  readonly agent_session_id: string | null
  readonly kind: string
  readonly content: string
  readonly status: string
  readonly created_at: Date
}

interface WorkerLogRow {
  readonly entry_id: string
  readonly session_alias: string
  readonly assignment_id: string
  readonly ticket_id: string
  readonly thread_id: string
  readonly content: string
  readonly entry_at: Date
}

interface AgentSessionRow {
  readonly id: string
  readonly channel_id: string
  readonly alias: string
  readonly role: string
  readonly status: string
  readonly summary: string | null
  readonly current_assignment_id: string | null
}

const toIso = (value: Date | string | null | undefined): string =>
  value === null || value === undefined
    ? new Date(0).toISOString()
    : value instanceof Date
      ? value.toISOString()
      : new Date(value).toISOString()

const reasonText = (
  reason: ReadonlyArray<string> | null | undefined
): string =>
  Array.isArray(reason) && reason.length > 0 ? ` — ${reason.join("; ")}` : ""

const kindOrder: Record<ConversationItemDto["kind"], number> = {
  trigger: 0,
  eval: 1,
  decision: 2,
  mandate: 3,
  assignment: 4,
  outbox: 5
}

const sortItems = (items: Array<ConversationItemDto>) =>
  [...items].sort((a, b) => {
    const byTime = a.createdAt.localeCompare(b.createdAt)
    if (byTime !== 0) return byTime
    const byKind = kindOrder[a.kind] - kindOrder[b.kind]
    return byKind !== 0 ? byKind : a.id.localeCompare(b.id)
  })

/**
 * Read-only workspace projection for `GET /api/workspace`.
 *
 * Assembles channels, threads (root trigger plus replies mixing triggers,
 * outbox replies, and synthesized eval/decision/mandate/assignment items),
 * agent sessions, and assignments directly from control-plane tables. Worker
 * `session_logs` content on assignment-bound sessions is projected as
 * `assignment` items so worker progress and reports appear inside the
 * originating thread.
 */
export class WorkspaceProjection extends Context.Service<
  WorkspaceProjection,
  {
    workspace(): Effect.Effect<WorkspaceDto, SqlError.SqlError>
  }
>()("ds-tag/source-web/WorkspaceProjection") {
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
        function* () {
          const [
            channelRows,
            sourceRows,
            threadRows,
            triggerRows,
            evalRows,
            decisionRows,
            mandateRows,
            ticketRows,
            assignmentRows,
            subscriptionRows,
            outboxRows,
            workerLogRows,
            sessionRows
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
            sql<SourceRow>`
            SELECT id::text, channel_id::text, type, name
            FROM sources
            ORDER BY channel_id, id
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
              tr.source_id::text AS source_id,
              tr.actor,
              tr.occurred_at,
              tr.content_snapshot
            FROM trigger_threads tt
            JOIN triggers tr ON tr.id = tt.trigger_id
            ORDER BY tr.occurred_at, tr.id
          `,
            sql<EvalRow>`
            SELECT
              e.id::text AS id,
              e.thread_id::text AS thread_id,
              e.status,
              e.policy_version,
              e.started_at,
              e.completed_at,
              (SELECT COUNT(*)::int FROM eval_triggers et WHERE et.eval_id = e.id) AS trigger_count
            FROM evals e
            ORDER BY e.id
          `,
            sql<DecisionRow>`
            SELECT
              d.id::text AS id,
              d.eval_id::text AS eval_id,
              d.thread_id::text AS thread_id,
              d.kind,
              d.strength,
              d.reason,
              d.decided_at
            FROM decisions d
            ORDER BY d.id
          `,
            sql<MandateRow>`
            SELECT
              m.id::text AS id,
              m.decision_id::text AS decision_id,
              m.scope,
              m.created_at
            FROM mandates m
            ORDER BY m.id
          `,
            sql<TicketRow>`
            SELECT
              t.id::text AS id,
              t.decision_id::text AS decision_id,
              t.channel_id::text AS channel_id,
              t.origin_thread_id::text AS origin_thread_id,
              t.title
            FROM tickets t
            ORDER BY t.id
          `,
            sql<AssignmentRow>`
            SELECT
              a.id::text AS id,
              a.ticket_id::text AS ticket_id,
              a.agent_session_id::text AS agent_session_id,
              a.state,
              a.report_state,
              a.report_summary,
              a.created_at
            FROM assignments a
            ORDER BY a.id
          `,
            sql<SubscriptionRow>`
            SELECT thread_id::text AS thread_id, ticket_id::text AS ticket_id
            FROM thread_subscriptions
            WHERE dropped_at IS NULL
            ORDER BY thread_id, ticket_id
          `,
            sql<OutboxRow>`
            SELECT
              o.id::text AS id,
              o.thread_id::text AS thread_id,
              o.ticket_id::text AS ticket_id,
              o.agent_session_id::text AS agent_session_id,
              o.kind,
              o.content,
              o.status,
              o.created_at
            FROM outbox_messages o
            ORDER BY o.id
          `,
            sql<WorkerLogRow>`
            SELECT
              sl.entry_id,
              s.alias AS session_alias,
              a.id::text AS assignment_id,
              t.id::text AS ticket_id,
              t.origin_thread_id::text AS thread_id,
              sl.content,
              sl.entry_at
            FROM session_logs sl
            JOIN agent_sessions s ON s.id = sl.session_id
            JOIN assignments a ON a.agent_session_id = s.id
            JOIN tickets t ON t.id = a.ticket_id
            WHERE sl.content IS NOT NULL
            ORDER BY sl.session_id, sl.sequence
          `,
            sql<AgentSessionRow>`
            SELECT
              s.id::text AS id,
              s.channel_id::text AS channel_id,
              s.alias,
              s.role,
              s.status,
              s.summary,
              (
                SELECT a.id::text
                FROM assignments a
                WHERE a.agent_session_id = s.id AND a.state <> 'ended'
                ORDER BY a.id DESC
                LIMIT 1
              ) AS current_assignment_id
            FROM agent_sessions s
            ORDER BY s.id
          `
          ])

          const sourceById = new Map(sourceRows.map((row) => [row.id, row]))
          const sourceLabel = (sourceId: string): string =>
            sourceById.get(sourceId)?.type ?? "web"

          const sourcesByChannel = new Map<string, Array<string>>()
          for (const source of sourceRows) {
            const labels = sourcesByChannel.get(source.channel_id) ?? []
            labels.push(source.type)
            sourcesByChannel.set(source.channel_id, labels)
          }

          const ticketByDecision = new Map(
            ticketRows.map((ticket) => [ticket.decision_id, ticket])
          )
          const ticketById = new Map(ticketRows.map((t) => [t.id, t]))
          const assignmentByTicket = new Map(
            assignmentRows.map((a) => [a.ticket_id, a])
          )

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
              sourceLabel: sourceLabel(trigger.source_id),
              domainRefs: { sourceId: trigger.source_id }
            })
          }

          for (const evalRow of evalRows) {
            const thread = threadRows.find((t) => t.id === evalRow.thread_id)
            if (thread === undefined) continue
            pushItem({
              id: `eval-${evalRow.id}`,
              channelId: thread.channel_id,
              threadId: evalRow.thread_id,
              authorId: routerAuthor,
              createdAt: toIso(evalRow.completed_at ?? evalRow.started_at),
              body: `Evaluated ${evalRow.trigger_count} trigger${evalRow.trigger_count === 1 ? "" : "s"} (${evalRow.status}, ${evalRow.policy_version})`,
              kind: "eval",
              domainRefs: { evalId: evalRow.id }
            })
          }

          for (const decision of decisionRows) {
            const thread = threadRows.find((t) => t.id === decision.thread_id)
            if (thread === undefined) continue
            const ticket = ticketByDecision.get(decision.id)
            pushItem({
              id: `decision-${decision.id}`,
              channelId: thread.channel_id,
              threadId: decision.thread_id,
              authorId: routerAuthor,
              createdAt: toIso(decision.decided_at),
              body:
                ticket === undefined
                  ? `Decision: ${decision.kind} (${decision.strength})${reasonText(decision.reason)}`
                  : `Decision: ${decision.kind} (${decision.strength})${reasonText(decision.reason)} → ticket #${ticket.id} "${ticket.title}"`,
              kind: "decision",
              domainRefs: {
                evalId: decision.eval_id,
                decisionId: decision.id,
                ...(ticket === undefined ? {} : { ticketId: ticket.id })
              }
            })
          }

          for (const mandate of mandateRows) {
            const ticket = ticketByDecision.get(mandate.decision_id)
            if (ticket === undefined) continue
            const assignment = assignmentByTicket.get(ticket.id)
            const approval = {
              id: mandate.id,
              title: ticket.title,
              summary: `Mandate ${mandate.id} authorizes ticket #${ticket.id}`,
              risk: "low",
              actions: [mandate.scope],
              expiresIn: "n/a",
              mandateScope: mandate.scope,
              ticketId: ticket.id,
              assignmentId: assignment?.id ?? "",
              status: "approved",
              resolutionLabel: "Accepted by router decision"
            } satisfies ApprovalDto
            pushItem({
              id: `mandate-${mandate.id}`,
              channelId: ticket.channel_id,
              threadId: ticket.origin_thread_id,
              authorId: routerAuthor,
              createdAt: toIso(mandate.created_at),
              body: `Mandate granted for ticket #${ticket.id}: ${mandate.scope}`,
              kind: "mandate",
              domainRefs: {
                decisionId: mandate.decision_id,
                mandateId: mandate.id,
                ticketId: ticket.id,
                ...(assignment === undefined
                  ? {}
                  : { assignmentId: assignment.id })
              },
              approval
            })
          }

          for (const assignment of assignmentRows) {
            const ticket = ticketById.get(assignment.ticket_id)
            if (ticket === undefined) continue
            const reportSuffix =
              assignment.report_summary === null
                ? ""
                : ` — ${assignment.report_summary}`
            pushItem({
              id: `assignment-${assignment.id}`,
              channelId: ticket.channel_id,
              threadId: ticket.origin_thread_id,
              authorId: workerAuthor,
              createdAt: toIso(assignment.created_at),
              body: `Assignment ${assignment.state} for ticket #${ticket.id} "${ticket.title}"${reportSuffix}`,
              kind: "assignment",
              domainRefs: {
                ticketId: ticket.id,
                assignmentId: assignment.id
              }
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
              domainRefs: {
                outboxId: message.id,
                ...(message.ticket_id === null
                  ? {}
                  : { ticketId: message.ticket_id })
              }
            })
          }

          for (const log of workerLogRows) {
            const thread = threadRows.find((t) => t.id === log.thread_id)
            if (thread === undefined) continue
            pushItem({
              id: `worker-log-${log.entry_id}-${log.assignment_id}`,
              channelId: thread.channel_id,
              threadId: log.thread_id,
              authorId: workerAuthor,
              createdAt: toIso(log.entry_at),
              body: log.content,
              kind: "assignment",
              domainRefs: {
                ticketId: log.ticket_id,
                assignmentId: log.assignment_id
              }
            })
          }

          const subscribersByThread = new Map<string, Array<string>>()
          for (const subscription of subscriptionRows) {
            const ticketIds =
              subscribersByThread.get(subscription.thread_id) ?? []
            ticketIds.push(subscription.ticket_id)
            subscribersByThread.set(subscription.thread_id, ticketIds)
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
              sourceLabel: sourceLabel(thread.source_id),
              status: thread.status as ThreadDto["status"],
              root,
              replies,
              subscriberTicketIds: subscribersByThread.get(thread.id) ?? []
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
              sourceLabels: sourcesByChannel.get(channel.id) ?? []
            } satisfies ChannelDto
          })

          const agentSessions = sessionRows.map((session) => {
            const base = {
              id: session.id,
              channelId: session.channel_id,
              displayName: session.alias,
              role: session.role as AgentSessionDto["role"],
              status: session.status as AgentSessionDto["status"],
              summary: session.summary ?? ""
            }
            return (
              session.current_assignment_id === null
                ? base
                : {
                    ...base,
                    currentAssignmentId: session.current_assignment_id
                  }
            ) as AgentSessionDto
          })

          const assignments = assignmentRows.flatMap((assignment) => {
            const ticket = ticketById.get(assignment.ticket_id)
            if (ticket === undefined) return []
            const mandate = mandateRows.find(
              (row) => row.decision_id === ticket.decision_id
            )
            const dto = {
              id: assignment.id,
              ticketId: assignment.ticket_id,
              ticketTitle: ticket.title,
              agentSessionId: assignment.agent_session_id ?? "",
              channelId: ticket.channel_id,
              threadId: ticket.origin_thread_id,
              state: assignment.state as AssignmentDto["state"],
              reportSummary: assignment.report_summary ?? "",
              mandateScope: mandate?.scope ?? ""
            }
            return [
              (assignment.report_state === null
                ? dto
                : {
                    ...dto,
                    reportState:
                      assignment.report_state as AssignmentDto["reportState"]
                  }) as AssignmentDto
            ]
          })

          return {
            channels,
            threadsByChannel,
            agentSessions,
            assignments
          } satisfies WorkspaceDto
        }
      )

      return WorkspaceProjection.of({ workspace })
    })
  )
}
