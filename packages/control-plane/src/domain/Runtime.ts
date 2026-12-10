import { Schema } from "effect"

/**
 * Validates a positive PostgreSQL identity value represented as a decimal string.
 *
 * The schema accepts decimal digits without a sign or leading zero. It is used
 * for identifiers crossing service boundaries, where JavaScript numbers would
 * lose precision for `BIGINT` values. Very large values that exceed PostgreSQL's
 * signed 64-bit range are rejected by the database rather than by this schema.
 */
export const DatabaseId = Schema.String.check(Schema.isPattern(/^[1-9]\d*$/))
export type DatabaseId = typeof DatabaseId.Type

/**
 * Validates the lifecycle states stored for a thread.
 */
export const ThreadStatus = Schema.Literals(["active", "muted", "closed"])
export type ThreadStatus = typeof ThreadStatus.Type

/**
 * Validates how directly a trigger addressed the agent.
 */
export const TriggerAddressed = Schema.Literals(["mention", "direct"])
export type TriggerAddressed = typeof TriggerAddressed.Type

/**
 * Validates the durable role of a logical agent identity.
 */
export const AgentRole = Schema.Literals(["router", "worker", "watchdog"])
export type AgentRole = typeof AgentRole.Type

/**
 * Validates the role values formerly stored directly on agent sessions.
 *
 * This alias is retained for compatibility. New code should use `AgentRole`;
 * the session row reads its role through the referenced logical agent.
 */
export const AgentSessionRole = AgentRole
export type AgentSessionRole = AgentRole

/**
 * Validates the operational status of an agent session.
 */
export const AgentSessionStatus = Schema.Literals([
  "idle",
  "running",
  "waiting",
  "ended",
  "failed"
])
export type AgentSessionStatus = typeof AgentSessionStatus.Type

/**
 * Validates the strength of authorization or inference attached to mandates.
 */
export const MandateStrength = Schema.Literals(["explicit", "inferred"])
export type MandateStrength = typeof MandateStrength.Type

/**
 * Validates the lifecycle states of a thread evaluation.
 */
export const EvalStatus = Schema.Literals([
  "active",
  "decided",
  "expired",
  "cancelled"
])
export type EvalStatus = typeof EvalStatus.Type

/**
 * Validates the routing outcome recorded by an evaluation decision.
 */
export const DecisionKind = Schema.Literals([
  "accept",
  "reopen",
  "stop",
  "ignore",
  "unavailable"
])
export type DecisionKind = typeof DecisionKind.Type

/**
 * Validates the ticket lifecycle states currently represented by the schema.
 */
export const TicketStatus = Schema.Literals(["open", "ended"])
export type TicketStatus = typeof TicketStatus.Type

/**
 * Validates the actor class that ended a ticket.
 */
export const TicketEndedBy = Schema.Literals(["executor", "human"])
export type TicketEndedBy = typeof TicketEndedBy.Type

/**
 * Validates the terminal outcome recorded for a ticket.
 */
export const TicketOutcome = Schema.Literals([
  "completed",
  "merged",
  "closed",
  "dropped",
  "stopped"
])
export type TicketOutcome = typeof TicketOutcome.Type

/**
 * Validates the execution state of one ticket assignment.
 */
export const AssignmentState = Schema.Literals(["pending", "running", "ended"])
export type AssignmentState = typeof AssignmentState.Type

/**
 * Validates the durable state most recently reported by an assigned worker.
 */
export const AssignmentReportState = Schema.Literals([
  "progress",
  "waiting",
  "ready",
  "blocked",
  "failed",
  "dropped"
])
export type AssignmentReportState = typeof AssignmentReportState.Type

/**
 * Validates the typed kind of context delivered to a ticket.
 */
export const InputKind = Schema.Literals([
  "trigger",
  "policy_changed",
  "reopen",
  "resumed",
  "text",
  "note"
])
export type InputKind = typeof InputKind.Type

/**
 * Validates the Pi session entry types represented in the SessionLogs projection.
 */
export const SessionLogEntryType = Schema.Literals([
  "message",
  "thinking_level_change",
  "model_change",
  "usage",
  "compaction",
  "branch_summary",
  "custom",
  "custom_message",
  "context_edit",
  "label",
  "session_info"
])
export type SessionLogEntryType = typeof SessionLogEntryType.Type

/**
 * Validates the opaque worker binding persisted in a worker session snapshot.
 *
 * `type` identifies the worker adapter and `id` identifies the worker within
 * that adapter. Both values are opaque to the control plane.
 */
export const WorkerBindingSnapshot = Schema.Struct({
  type: Schema.String,
  id: Schema.String
})
export type WorkerBindingSnapshot = typeof WorkerBindingSnapshot.Type

/**
 * Validates the control-plane representation of a channel row.
 *
 * Nullable database columns are represented as `null`, and timestamps use
 * `DateTime.Utc` values after row decoding.
 */
export const Channel = Schema.Struct({
  id: DatabaseId,
  alias: Schema.String,
  name: Schema.String,
  config: Schema.JsonObject,
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc
})
export type Channel = typeof Channel.Type

/**
 * Validates the control-plane representation of an external source row.
 */
export const Source = Schema.Struct({
  id: DatabaseId,
  channelId: DatabaseId,
  alias: Schema.String,
  type: Schema.String,
  name: Schema.String,
  externalUrl: Schema.NullOr(Schema.String),
  isDefault: Schema.Boolean,
  config: Schema.JsonObject,
  readPosition: Schema.JsonObject,
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc
})
export type Source = typeof Source.Type

/**
 * Validates the control-plane representation of a source-native thread.
 */
export const Thread = Schema.Struct({
  id: DatabaseId,
  sourceId: DatabaseId,
  alias: Schema.String,
  externalKey: Schema.String,
  summary: Schema.NullOr(Schema.String),
  status: ThreadStatus,
  meta: Schema.JsonObject,
  lastTriggerAt: Schema.NullOr(Schema.DateTimeUtc),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc
})
export type Thread = typeof Thread.Type

/**
 * Validates the immutable control-plane representation of a trigger.
 */
export const Trigger = Schema.Struct({
  id: DatabaseId,
  sourceId: DatabaseId,
  alias: Schema.String,
  actor: Schema.NullOr(Schema.String),
  isHuman: Schema.Boolean,
  addressed: Schema.NullOr(TriggerAddressed),
  occurredAt: Schema.DateTimeUtc,
  contentSnapshot: Schema.String,
  preview: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  meta: Schema.JsonObject,
  createdAt: Schema.DateTimeUtc
})
export type Trigger = typeof Trigger.Type

/**
 * Validates the control-plane representation of a long-lived logical agent.
 *
 * The agent owns durable identity, role, and configuration. AgentSessions are
 * rotatable operational episodes for one agent rather than independent logical
 * identities.
 */
export const Agent = Schema.Struct({
  id: DatabaseId,
  channelId: DatabaseId,
  alias: Schema.String,
  role: AgentRole,
  config: Schema.JsonObject,
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc
})
export type Agent = typeof Agent.Type

/**
 * Validates the control-plane representation of an agent session state machine.
 *
 * The session retains its channel as an operational routing denormalization;
 * the database enforces that it matches the referenced agent's channel.
 */
export const AgentSession = Schema.Struct({
  id: DatabaseId,
  agentId: DatabaseId,
  channelId: DatabaseId,
  parentSessionId: Schema.NullOr(DatabaseId),
  alias: Schema.String,
  status: AgentSessionStatus,
  summary: Schema.NullOr(Schema.String),
  stateSnapshot: Schema.JsonObject,
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  endedAt: Schema.NullOr(Schema.DateTimeUtc)
})
export type AgentSession = typeof AgentSession.Type

/**
 * Validates a judgment process over a batch of triggers on a thread.
 */
export const Eval = Schema.Struct({
  id: DatabaseId,
  threadId: DatabaseId,
  routerSessionId: Schema.NullOr(DatabaseId),
  primaryTriggerId: Schema.NullOr(DatabaseId),
  strength: MandateStrength,
  status: EvalStatus,
  actor: Schema.NullOr(Schema.String),
  basis: Schema.JsonObject,
  policyVersion: Schema.String,
  startedAt: Schema.DateTimeUtc,
  deliveredAt: Schema.NullOr(Schema.DateTimeUtc),
  deadline: Schema.NullOr(Schema.DateTimeUtc),
  completedAt: Schema.NullOr(Schema.DateTimeUtc)
})
export type Eval = typeof Eval.Type

/**
 * Validates the recorded outcome of an evaluation.
 */
export const Decision = Schema.Struct({
  id: DatabaseId,
  evalId: DatabaseId,
  threadId: DatabaseId,
  kind: DecisionKind,
  strength: MandateStrength,
  policyVersion: Schema.String,
  reason: Schema.Json,
  audit: Schema.JsonObject,
  decidedAt: Schema.DateTimeUtc
})
export type Decision = typeof Decision.Type

/**
 * Validates the immutable authorization under which a ticket executes.
 */
export const Mandate = Schema.Struct({
  id: DatabaseId,
  decisionId: DatabaseId,
  policyVersion: Schema.String,
  strength: MandateStrength,
  scope: Schema.String,
  actor: Schema.NullOr(Schema.String),
  basis: Schema.JsonObject,
  createdAt: Schema.DateTimeUtc
})
export type Mandate = typeof Mandate.Type

/**
 * Validates the control-plane representation of authorized work.
 *
 * A ticket's state is independent of any one assignment or worker session.
 */
export const Ticket = Schema.Struct({
  id: DatabaseId,
  channelId: DatabaseId,
  decisionId: DatabaseId,
  mandateId: DatabaseId,
  originThreadId: DatabaseId,
  originTriggerId: Schema.NullOr(DatabaseId),
  alias: Schema.String,
  title: Schema.String,
  status: TicketStatus,
  attention: Schema.NullOr(Schema.Json),
  endedAt: Schema.NullOr(Schema.DateTimeUtc),
  endedBy: Schema.NullOr(TicketEndedBy),
  outcome: Schema.NullOr(TicketOutcome),
  endReason: Schema.NullOr(Schema.String),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc
})
export type Ticket = typeof Ticket.Type

/**
 * Validates one binding of a ticket to a worker execution attempt.
 */
export const Assignment = Schema.Struct({
  id: DatabaseId,
  ticketId: DatabaseId,
  agentSessionId: Schema.NullOr(DatabaseId),
  alias: Schema.String,
  state: AssignmentState,
  reportState: Schema.NullOr(AssignmentReportState),
  reportSummary: Schema.NullOr(Schema.String),
  reportedAt: Schema.NullOr(Schema.DateTimeUtc),
  deliveryError: Schema.NullOr(Schema.String),
  deliveryFailedAt: Schema.NullOr(Schema.DateTimeUtc),
  createdAt: Schema.DateTimeUtc,
  startedAt: Schema.NullOr(Schema.DateTimeUtc),
  deliveredAt: Schema.NullOr(Schema.DateTimeUtc),
  idleAt: Schema.NullOr(Schema.DateTimeUtc),
  endedAt: Schema.NullOr(Schema.DateTimeUtc),
  endedReason: Schema.NullOr(Schema.String)
})
export type Assignment = typeof Assignment.Type

/**
 * Validates a typed piece of context associated with a ticket.
 */
export const Input = Schema.Struct({
  id: DatabaseId,
  ticketId: DatabaseId,
  kind: InputKind,
  triggerId: Schema.NullOr(DatabaseId),
  payload: Schema.JsonObject,
  note: Schema.NullOr(Schema.String),
  isHuman: Schema.Boolean,
  isContext: Schema.Boolean,
  deliveredToAssignmentId: Schema.NullOr(DatabaseId),
  deliveredAt: Schema.NullOr(Schema.DateTimeUtc),
  readAt: Schema.NullOr(Schema.DateTimeUtc),
  createdAt: Schema.DateTimeUtc
})
export type Input = typeof Input.Type

/**
 * Validates one append-only Pi-aligned execution or memory record for an agent session.
 *
 * `content` is the searchable projection and may be truncated. `rawData` is the
 * persisted projected entry, while the exact untrimmed runtime record remains
 * in the runtime journal. `truncation` describes the projection policy and
 * byte or character counts when `truncated` is true.
 */
export const SessionLog = Schema.Struct({
  id: DatabaseId,
  sessionId: DatabaseId,
  sequence: Schema.Int,
  entryId: Schema.String,
  parentEntryId: Schema.NullOr(Schema.String),
  entryType: SessionLogEntryType,
  customType: Schema.NullOr(Schema.String),
  role: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.String),
  rawData: Schema.JsonObject,
  truncated: Schema.Boolean,
  truncation: Schema.NullOr(Schema.JsonObject),
  entryAt: Schema.DateTimeUtc,
  createdAt: Schema.DateTimeUtc
})
export type SessionLog = typeof SessionLog.Type
