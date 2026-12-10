import { Schema } from "effect"
import {
  AgentRole,
  AgentSessionStatus,
  AssignmentReportState,
  AssignmentState,
  DecisionKind,
  EvalStatus,
  InputKind,
  MandateStrength,
  SessionLogEntryType,
  ThreadStatus,
  TicketEndedBy,
  TicketOutcome,
  TicketStatus,
  TriggerAddressed,
  type Agent,
  type AgentSession,
  type Assignment,
  type Channel,
  type Decision,
  type Eval,
  type Input,
  type Mandate,
  type SessionLog,
  type Source,
  type Thread,
  type Ticket,
  type Trigger
} from "../domain/Runtime.js"

/**
 * Validates a positive `BIGINT` identity value as returned by PostgreSQL.
 */
export const DatabaseBigIntId = Schema.BigInt.check(
  Schema.isGreaterThanBigInt(0n)
)
export type DatabaseBigIntId = typeof DatabaseBigIntId.Type

const idText = (id: bigint) => id.toString()

/**
 * Validates a row read from the `channels` table.
 */
export const ChannelRow = Schema.Struct({
  id: DatabaseBigIntId,
  alias: Schema.String,
  name: Schema.String,
  config: Schema.JsonObject,
  created_at: Schema.DateTimeUtcFromDate,
  updated_at: Schema.DateTimeUtcFromDate
})
export type ChannelRow = typeof ChannelRow.Type

/**
 * Validates a row read from the `agents` table.
 */
export const AgentRow = Schema.Struct({
  id: DatabaseBigIntId,
  channel_id: DatabaseBigIntId,
  alias: Schema.String,
  role: AgentRole,
  config: Schema.JsonObject,
  created_at: Schema.DateTimeUtcFromDate,
  updated_at: Schema.DateTimeUtcFromDate
})
export type AgentRow = typeof AgentRow.Type

/**
 * Validates a row read from the `sources` table.
 */
export const SourceRow = Schema.Struct({
  id: DatabaseBigIntId,
  channel_id: DatabaseBigIntId,
  alias: Schema.String,
  type: Schema.String,
  name: Schema.String,
  external_url: Schema.NullOr(Schema.String),
  is_default: Schema.Boolean,
  config: Schema.JsonObject,
  read_position: Schema.JsonObject,
  created_at: Schema.DateTimeUtcFromDate,
  updated_at: Schema.DateTimeUtcFromDate
})
export type SourceRow = typeof SourceRow.Type

/**
 * Validates a row read from the `threads` table.
 */
export const ThreadRow = Schema.Struct({
  id: DatabaseBigIntId,
  source_id: DatabaseBigIntId,
  alias: Schema.String,
  external_key: Schema.String,
  summary: Schema.NullOr(Schema.String),
  status: ThreadStatus,
  meta: Schema.JsonObject,
  last_trigger_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  created_at: Schema.DateTimeUtcFromDate,
  updated_at: Schema.DateTimeUtcFromDate
})
export type ThreadRow = typeof ThreadRow.Type

/**
 * Validates a row read from the immutable `triggers` table.
 */
export const TriggerRow = Schema.Struct({
  id: DatabaseBigIntId,
  source_id: DatabaseBigIntId,
  alias: Schema.String,
  actor: Schema.NullOr(Schema.String),
  is_human: Schema.Boolean,
  addressed: Schema.NullOr(TriggerAddressed),
  occurred_at: Schema.DateTimeUtcFromDate,
  content_snapshot: Schema.String,
  preview: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  meta: Schema.JsonObject,
  created_at: Schema.DateTimeUtcFromDate
})
export type TriggerRow = typeof TriggerRow.Type

/**
 * Validates a row read from the `agent_sessions` table.
 */
export const AgentSessionRow = Schema.Struct({
  id: DatabaseBigIntId,
  agent_id: DatabaseBigIntId,
  channel_id: DatabaseBigIntId,
  parent_session_id: Schema.NullOr(DatabaseBigIntId),
  alias: Schema.String,
  status: AgentSessionStatus,
  summary: Schema.NullOr(Schema.String),
  state_snapshot: Schema.JsonObject,
  created_at: Schema.DateTimeUtcFromDate,
  updated_at: Schema.DateTimeUtcFromDate,
  ended_at: Schema.NullOr(Schema.DateTimeUtcFromDate)
})
export type AgentSessionRow = typeof AgentSessionRow.Type

/**
 * Validates a row read from the `evals` table.
 */
export const EvalRow = Schema.Struct({
  id: DatabaseBigIntId,
  thread_id: DatabaseBigIntId,
  router_session_id: Schema.NullOr(DatabaseBigIntId),
  primary_trigger_id: Schema.NullOr(DatabaseBigIntId),
  strength: MandateStrength,
  status: EvalStatus,
  actor: Schema.NullOr(Schema.String),
  basis: Schema.JsonObject,
  policy_version: Schema.String,
  started_at: Schema.DateTimeUtcFromDate,
  delivered_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  deadline: Schema.NullOr(Schema.DateTimeUtcFromDate),
  completed_at: Schema.NullOr(Schema.DateTimeUtcFromDate)
})
export type EvalRow = typeof EvalRow.Type

/**
 * Validates a row read from the `decisions` table.
 */
export const DecisionRow = Schema.Struct({
  id: DatabaseBigIntId,
  eval_id: DatabaseBigIntId,
  thread_id: DatabaseBigIntId,
  kind: DecisionKind,
  strength: MandateStrength,
  policy_version: Schema.String,
  reason: Schema.Json,
  audit: Schema.JsonObject,
  decided_at: Schema.DateTimeUtcFromDate
})
export type DecisionRow = typeof DecisionRow.Type

/**
 * Validates a row read from the `mandates` table.
 */
export const MandateRow = Schema.Struct({
  id: DatabaseBigIntId,
  decision_id: DatabaseBigIntId,
  policy_version: Schema.String,
  strength: MandateStrength,
  scope: Schema.String,
  actor: Schema.NullOr(Schema.String),
  basis: Schema.JsonObject,
  created_at: Schema.DateTimeUtcFromDate
})
export type MandateRow = typeof MandateRow.Type

/**
 * Validates a row read from the `tickets` table.
 */
export const TicketRow = Schema.Struct({
  id: DatabaseBigIntId,
  channel_id: DatabaseBigIntId,
  decision_id: DatabaseBigIntId,
  mandate_id: DatabaseBigIntId,
  origin_thread_id: DatabaseBigIntId,
  origin_trigger_id: Schema.NullOr(DatabaseBigIntId),
  alias: Schema.String,
  title: Schema.String,
  status: TicketStatus,
  attention: Schema.NullOr(Schema.Json),
  ended_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  ended_by: Schema.NullOr(TicketEndedBy),
  outcome: Schema.NullOr(TicketOutcome),
  end_reason: Schema.NullOr(Schema.String),
  created_at: Schema.DateTimeUtcFromDate,
  updated_at: Schema.DateTimeUtcFromDate
})
export type TicketRow = typeof TicketRow.Type

/**
 * Validates a row read from the `assignments` table.
 */
export const AssignmentRow = Schema.Struct({
  id: DatabaseBigIntId,
  ticket_id: DatabaseBigIntId,
  agent_session_id: Schema.NullOr(DatabaseBigIntId),
  alias: Schema.String,
  state: AssignmentState,
  report_state: Schema.NullOr(AssignmentReportState),
  report_summary: Schema.NullOr(Schema.String),
  reported_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  delivery_error: Schema.NullOr(Schema.String),
  delivery_failed_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  created_at: Schema.DateTimeUtcFromDate,
  started_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  delivered_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  idle_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  ended_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  ended_reason: Schema.NullOr(Schema.String)
})
export type AssignmentRow = typeof AssignmentRow.Type

/**
 * Validates a row read from the `inputs` table.
 */
export const InputRow = Schema.Struct({
  id: DatabaseBigIntId,
  ticket_id: DatabaseBigIntId,
  kind: InputKind,
  trigger_id: Schema.NullOr(DatabaseBigIntId),
  payload: Schema.JsonObject,
  note: Schema.NullOr(Schema.String),
  is_human: Schema.Boolean,
  is_context: Schema.Boolean,
  delivered_to_assignment_id: Schema.NullOr(DatabaseBigIntId),
  delivered_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  read_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  created_at: Schema.DateTimeUtcFromDate
})
export type InputRow = typeof InputRow.Type

/**
 * Validates a row read from the append-only `session_logs` table.
 */
export const SessionLogRow = Schema.Struct({
  id: DatabaseBigIntId,
  session_id: DatabaseBigIntId,
  sequence: Schema.Int,
  entry_id: Schema.String,
  parent_entry_id: Schema.NullOr(Schema.String),
  entry_type: SessionLogEntryType,
  custom_type: Schema.NullOr(Schema.String),
  role: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.String),
  raw_data: Schema.JsonObject,
  truncated: Schema.Boolean,
  truncation: Schema.NullOr(Schema.JsonObject),
  entry_at: Schema.DateTimeUtcFromDate,
  created_at: Schema.DateTimeUtcFromDate
})
export type SessionLogRow = typeof SessionLogRow.Type

/**
 * Converts a validated channel row into its runtime representation.
 */
export const channelFromRow = (row: ChannelRow): Channel => ({
  id: idText(row.id),
  alias: row.alias,
  name: row.name,
  config: row.config,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

/**
 * Converts a validated agent row into its runtime representation.
 */
export const agentFromRow = (row: AgentRow): Agent => ({
  id: idText(row.id),
  channelId: idText(row.channel_id),
  alias: row.alias,
  role: row.role,
  config: row.config,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

/**
 * Converts a validated source row into its runtime representation.
 */
export const sourceFromRow = (row: SourceRow): Source => ({
  id: idText(row.id),
  channelId: idText(row.channel_id),
  alias: row.alias,
  type: row.type,
  name: row.name,
  externalUrl: row.external_url,
  isDefault: row.is_default,
  config: row.config,
  readPosition: row.read_position,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

/**
 * Converts a validated thread row into its runtime representation.
 */
export const threadFromRow = (row: ThreadRow): Thread => ({
  id: idText(row.id),
  sourceId: idText(row.source_id),
  alias: row.alias,
  externalKey: row.external_key,
  summary: row.summary,
  status: row.status,
  meta: row.meta,
  lastTriggerAt: row.last_trigger_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

/**
 * Converts a validated trigger row into its immutable runtime representation.
 */
export const triggerFromRow = (row: TriggerRow): Trigger => ({
  id: idText(row.id),
  sourceId: idText(row.source_id),
  alias: row.alias,
  actor: row.actor,
  isHuman: row.is_human,
  addressed: row.addressed,
  occurredAt: row.occurred_at,
  contentSnapshot: row.content_snapshot,
  preview: row.preview,
  url: row.url,
  meta: row.meta,
  createdAt: row.created_at
})

/**
 * Converts a validated agent session row into its runtime representation.
 */
export const agentSessionFromRow = (row: AgentSessionRow): AgentSession => ({
  id: idText(row.id),
  agentId: idText(row.agent_id),
  channelId: idText(row.channel_id),
  parentSessionId:
    row.parent_session_id === null ? null : idText(row.parent_session_id),
  alias: row.alias,
  status: row.status,
  summary: row.summary,
  stateSnapshot: row.state_snapshot,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  endedAt: row.ended_at
})

/**
 * Converts a validated eval row into its runtime representation.
 */
export const evalFromRow = (row: EvalRow): Eval => ({
  id: idText(row.id),
  threadId: idText(row.thread_id),
  routerSessionId:
    row.router_session_id === null ? null : idText(row.router_session_id),
  primaryTriggerId:
    row.primary_trigger_id === null ? null : idText(row.primary_trigger_id),
  strength: row.strength,
  status: row.status,
  actor: row.actor,
  basis: row.basis,
  policyVersion: row.policy_version,
  startedAt: row.started_at,
  deliveredAt: row.delivered_at,
  deadline: row.deadline,
  completedAt: row.completed_at
})

/**
 * Converts a validated decision row into its runtime representation.
 */
export const decisionFromRow = (row: DecisionRow): Decision => ({
  id: idText(row.id),
  evalId: idText(row.eval_id),
  threadId: idText(row.thread_id),
  kind: row.kind,
  strength: row.strength,
  policyVersion: row.policy_version,
  reason: row.reason,
  audit: row.audit,
  decidedAt: row.decided_at
})

/**
 * Converts a validated mandate row into its runtime representation.
 */
export const mandateFromRow = (row: MandateRow): Mandate => ({
  id: idText(row.id),
  decisionId: idText(row.decision_id),
  policyVersion: row.policy_version,
  strength: row.strength,
  scope: row.scope,
  actor: row.actor,
  basis: row.basis,
  createdAt: row.created_at
})

/**
 * Converts a validated ticket row into its runtime representation.
 */
export const ticketFromRow = (row: TicketRow): Ticket => ({
  id: idText(row.id),
  channelId: idText(row.channel_id),
  decisionId: idText(row.decision_id),
  mandateId: idText(row.mandate_id),
  originThreadId: idText(row.origin_thread_id),
  originTriggerId:
    row.origin_trigger_id === null ? null : idText(row.origin_trigger_id),
  alias: row.alias,
  title: row.title,
  status: row.status,
  attention: row.attention,
  endedAt: row.ended_at,
  endedBy: row.ended_by,
  outcome: row.outcome,
  endReason: row.end_reason,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

/**
 * Converts a validated assignment row into its runtime representation.
 */
export const assignmentFromRow = (row: AssignmentRow): Assignment => ({
  id: idText(row.id),
  ticketId: idText(row.ticket_id),
  agentSessionId:
    row.agent_session_id === null ? null : idText(row.agent_session_id),
  alias: row.alias,
  state: row.state,
  reportState: row.report_state,
  reportSummary: row.report_summary,
  reportedAt: row.reported_at,
  deliveryError: row.delivery_error,
  deliveryFailedAt: row.delivery_failed_at,
  createdAt: row.created_at,
  startedAt: row.started_at,
  deliveredAt: row.delivered_at,
  idleAt: row.idle_at,
  endedAt: row.ended_at,
  endedReason: row.ended_reason
})

/**
 * Converts a validated input row into its runtime representation.
 */
export const inputFromRow = (row: InputRow): Input => ({
  id: idText(row.id),
  ticketId: idText(row.ticket_id),
  kind: row.kind,
  triggerId: row.trigger_id === null ? null : idText(row.trigger_id),
  payload: row.payload,
  note: row.note,
  isHuman: row.is_human,
  isContext: row.is_context,
  deliveredToAssignmentId:
    row.delivered_to_assignment_id === null
      ? null
      : idText(row.delivered_to_assignment_id),
  deliveredAt: row.delivered_at,
  readAt: row.read_at,
  createdAt: row.created_at
})

/**
 * Converts a validated session log row into its runtime representation.
 */
export const sessionLogFromRow = (row: SessionLogRow): SessionLog => ({
  id: idText(row.id),
  sessionId: idText(row.session_id),
  sequence: row.sequence,
  entryId: row.entry_id,
  parentEntryId: row.parent_entry_id,
  entryType: row.entry_type,
  customType: row.custom_type,
  role: row.role,
  content: row.content,
  rawData: row.raw_data,
  truncated: row.truncated,
  truncation: row.truncation,
  entryAt: row.entry_at,
  createdAt: row.created_at
})
