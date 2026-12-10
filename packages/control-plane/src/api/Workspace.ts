import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api"
import {
  AgentRole,
  AgentSessionStatus,
  AssignmentReportState,
  AssignmentState,
  DatabaseId,
  ThreadStatus
} from "../domain/Runtime.js"

/**
 * Channel summary served to the web workspace view.
 *
 * `topic`, `privacy`, `memberCount`, `unreadCount`, and `mentionCount` are
 * web-facing projections; `sourceLabels` lists the labels of the channel's
 * configured sources.
 */
export const ChannelDto = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  topic: Schema.String,
  privacy: Schema.Literals(["public", "private"]),
  memberCount: Schema.Int,
  unreadCount: Schema.Int,
  mentionCount: Schema.Int,
  sourceLabels: Schema.Array(Schema.String)
})
export type ChannelDto = typeof ChannelDto.Type

/**
 * Domain object references attached to a conversation item.
 *
 * Every field is optional because each item kind only references the domain
 * objects that produced it.
 */
export const DomainRefsDto = Schema.Struct({
  sourceId: Schema.optionalKey(Schema.String),
  evalId: Schema.optionalKey(Schema.String),
  decisionId: Schema.optionalKey(Schema.String),
  mandateId: Schema.optionalKey(Schema.String),
  ticketId: Schema.optionalKey(Schema.String),
  assignmentId: Schema.optionalKey(Schema.String),
  outboxId: Schema.optionalKey(Schema.String)
})
export type DomainRefsDto = typeof DomainRefsDto.Type

/**
 * Approval projection attached to a Mandate conversation item.
 *
 * Router-accepted mandates are reported as already approved; `resolutionLabel`
 * explains who resolved the approval.
 */
export const ApprovalDto = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  risk: Schema.Literals(["low", "medium", "high"]),
  actions: Schema.Array(Schema.String),
  expiresIn: Schema.String,
  mandateScope: Schema.String,
  ticketId: Schema.String,
  assignmentId: Schema.String,
  status: Schema.Literals(["pending", "approved", "rejected"]),
  resolutionLabel: Schema.optionalKey(Schema.String)
})
export type ApprovalDto = typeof ApprovalDto.Type

/**
 * One conversation item in a thread: a trigger, an outbound reply, or a
 * synthesized projection of an eval, decision, mandate, or assignment event.
 */
export const ConversationItemDto = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  threadId: Schema.String,
  authorId: Schema.String,
  createdAt: Schema.String,
  body: Schema.String,
  kind: Schema.Literals([
    "trigger",
    "outbox",
    "eval",
    "decision",
    "mandate",
    "assignment"
  ]),
  sourceLabel: Schema.optionalKey(Schema.String),
  domainRefs: Schema.optionalKey(DomainRefsDto),
  approval: Schema.optionalKey(ApprovalDto)
})
export type ConversationItemDto = typeof ConversationItemDto.Type

/**
 * Thread projection with the root conversation item first and replies in
 * chronological order.
 */
export const ThreadDto = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  sourceLabel: Schema.String,
  status: ThreadStatus,
  root: ConversationItemDto,
  replies: Schema.Array(ConversationItemDto),
  subscriberTicketIds: Schema.Array(Schema.String)
})
export type ThreadDto = typeof ThreadDto.Type

/** AgentSession summary served to the web workspace view. */
export const AgentSessionDto = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  displayName: Schema.String,
  role: AgentRole,
  status: AgentSessionStatus,
  summary: Schema.String,
  currentAssignmentId: Schema.optionalKey(Schema.String)
})
export type AgentSessionDto = typeof AgentSessionDto.Type

/** Assignment summary linked back to the thread where work is visible. */
export const AssignmentDto = Schema.Struct({
  id: Schema.String,
  ticketId: Schema.String,
  ticketTitle: Schema.String,
  agentSessionId: Schema.String,
  channelId: Schema.String,
  threadId: Schema.String,
  state: AssignmentState,
  reportState: Schema.optionalKey(AssignmentReportState),
  reportSummary: Schema.String,
  mandateScope: Schema.String
})
export type AssignmentDto = typeof AssignmentDto.Type

/** Complete workspace projection returned by `GET /api/workspace`. */
export const WorkspaceDto = Schema.Struct({
  channels: Schema.Array(ChannelDto),
  threadsByChannel: Schema.Record(Schema.String, Schema.Array(ThreadDto)),
  agentSessions: Schema.Array(AgentSessionDto),
  assignments: Schema.Array(AssignmentDto)
})
export type WorkspaceDto = typeof WorkspaceDto.Type

/** Body accepted by message and reply creation endpoints. */
export const PostMessageBody = Schema.Struct({
  text: Schema.NonEmptyString.check(Schema.isMaxLength(8192))
})
export type PostMessageBody = typeof PostMessageBody.Type

/** Response returned by message and reply creation endpoints. */
export const PostMessageResult = Schema.Struct({
  threadId: DatabaseId,
  triggerId: DatabaseId
})
export type PostMessageResult = typeof PostMessageResult.Type

/** A channel or thread identifier that does not resolve to a stored row. */
export class WorkspaceNotFoundError extends HttpApiError.Problem<WorkspaceNotFoundError>()(
  "WorkspaceNotFoundError",
  {
    type: "https://ds-tag.dev/problems/workspace-not-found",
    status: 404,
    title: "Workspace resource not found"
  },
  {
    resource: Schema.Literals(["channel", "thread"]),
    resourceId: Schema.String
  }
) {}

/** An ingestion or projection failure while serving the workspace API. */
export class WorkspaceInternalError extends HttpApiError.Problem<WorkspaceInternalError>()(
  "WorkspaceInternalError",
  {
    type: "https://ds-tag.dev/problems/workspace-internal",
    status: 500,
    title: "Workspace operation failed"
  },
  {
    operation: Schema.String,
    detail: Schema.String
  }
) {}

/**
 * Web workspace endpoints consumed by the browser app.
 *
 * `GET /api/workspace` returns the full workspace projection. The two POST
 * endpoints ingest web-source messages: a top-level channel message creates a
 * new thread and trigger, and a thread reply appends a trigger to an existing
 * thread.
 */
export class WorkspaceApi extends HttpApiGroup.make("workspace", {
  topLevel: true
})
  .add(
    HttpApiEndpoint.get("workspace", "/api/workspace", {
      success: WorkspaceDto,
      error: WorkspaceInternalError
    })
  )
  .add(
    HttpApiEndpoint.post(
      "postChannelMessage",
      "/api/channels/:channelId/messages",
      {
        params: Schema.Struct({ channelId: Schema.String }),
        payload: PostMessageBody,
        success: PostMessageResult,
        error: [WorkspaceNotFoundError, WorkspaceInternalError]
      }
    )
  )
  .add(
    HttpApiEndpoint.post("postThreadReply", "/api/threads/:threadId/replies", {
      params: Schema.Struct({ threadId: Schema.String }),
      payload: PostMessageBody,
      success: PostMessageResult,
      error: [WorkspaceNotFoundError, WorkspaceInternalError]
    })
  ) {}
