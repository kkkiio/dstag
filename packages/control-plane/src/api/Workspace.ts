import { Context, Schema } from "effect"
import {
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiMiddleware
} from "effect/http-api"
import {
  ChannelSettings,
  ChannelSettingsPatch
} from "../domain/ChannelSettings.js"
import { DatabaseId, ThreadStatus } from "../domain/Runtime.js"

/** User identity made available to workspace handlers after authentication. */
export interface WorkspaceUser {
  readonly id: string
  readonly email: string
  readonly name: string
}

/** Current authenticated dschat user for a workspace request. */
export class CurrentWorkspaceUser extends Context.Service<
  CurrentWorkspaceUser,
  WorkspaceUser
>()("dstag/control-plane/CurrentWorkspaceUser") {}

/** Authentication is missing, expired, or invalid for a workspace endpoint. */
export class WorkspaceUnauthorizedError extends HttpApiError.Problem<WorkspaceUnauthorizedError>()(
  "WorkspaceUnauthorizedError",
  {
    type: "https://dstag.dev/problems/workspace-unauthorized",
    status: 401,
    title: "Authentication required"
  },
  {
    detail: Schema.String
  }
) {}

/** Cookie-session authentication middleware for dschat workspace endpoints. */
export class WorkspaceAuth extends HttpApiMiddleware.Service<
  WorkspaceAuth,
  { readonly provides: CurrentWorkspaceUser }
>()("dstag/control-plane/WorkspaceAuth", {
  error: WorkspaceUnauthorizedError
}) {}

/** Channel summary served to the dschat workspace view. */
export const ChannelDto = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  topic: Schema.String,
  privacy: Schema.Literals(["public", "private"]),
  memberCount: Schema.Int,
  unreadCount: Schema.Int,
  mentionCount: Schema.Int,
  settings: ChannelSettings
})
export type ChannelDto = typeof ChannelDto.Type

/** Reaction summary attached to a user-facing conversation item. */
export const ReactionDto = Schema.Struct({
  emoji: Schema.String,
  count: Schema.Int,
  active: Schema.optionalKey(Schema.Boolean)
})
export type ReactionDto = typeof ReactionDto.Type

/** One user-facing conversation item in a thread: a trigger or an outbound agent reply. */
export const ConversationItemDto = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  threadId: Schema.String,
  authorId: Schema.String,
  createdAt: Schema.String,
  body: Schema.String,
  kind: Schema.Literals(["trigger", "outbox"]),
  reactions: Schema.optionalKey(Schema.Array(ReactionDto))
})
export type ConversationItemDto = typeof ConversationItemDto.Type

/** One concise, user-presentable agent activity detail for a thread. */
export const ThreadAgentDetailDto = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  label: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  tone: Schema.Literals(["neutral", "active", "success", "warning", "error"])
})
export type ThreadAgentDetailDto = typeof ThreadAgentDetailDto.Type

/** Thread projection with the root conversation item first and replies in chronological order. */
export const ThreadDto = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  status: ThreadStatus,
  root: ConversationItemDto,
  replies: Schema.Array(ConversationItemDto),
  agentDetails: Schema.Array(ThreadAgentDetailDto)
})
export type ThreadDto = typeof ThreadDto.Type

/** Clean user-facing workspace projection returned by `GET /api/workspace`. */
export const WorkspaceDto = Schema.Struct({
  channels: Schema.Array(ChannelDto),
  threadsByChannel: Schema.Record(Schema.String, Schema.Array(ThreadDto))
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

/** Body accepted by the reaction toggle endpoint. */
export const ToggleReactionBody = Schema.Struct({
  emoji: Schema.NonEmptyString.check(Schema.isMaxLength(64))
})
export type ToggleReactionBody = typeof ToggleReactionBody.Type

/** Updated reaction summary returned after toggling one reaction. */
export const ToggleReactionResult = Schema.Struct({
  itemId: Schema.String,
  reactions: Schema.Array(ReactionDto)
})
export type ToggleReactionResult = typeof ToggleReactionResult.Type

/** A channel or thread identifier that does not resolve to a stored row. */
export class WorkspaceNotFoundError extends HttpApiError.Problem<WorkspaceNotFoundError>()(
  "WorkspaceNotFoundError",
  {
    type: "https://dstag.dev/problems/workspace-not-found",
    status: 404,
    title: "Workspace resource not found"
  },
  {
    resource: Schema.Literals(["channel", "thread", "conversationItem"]),
    resourceId: Schema.String
  }
) {}

/** An ingestion or projection failure while serving the workspace API. */
export class WorkspaceInternalError extends HttpApiError.Problem<WorkspaceInternalError>()(
  "WorkspaceInternalError",
  {
    type: "https://dstag.dev/problems/workspace-internal",
    status: 500,
    title: "Workspace operation failed"
  },
  {
    operation: Schema.String,
    detail: Schema.String
  }
) {}

/**
 * Workspace endpoints consumed by dschat.
 *
 * `GET /api/workspace` returns the clean user-facing workspace projection.
 * Message endpoints ingest dschat conversation, and channel settings endpoints
 * read or patch router behavior and conversation presentation configuration
 * scoped to one channel. Operational audit/execution internals are intentionally
 * absent from this API.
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
  )
  .add(
    HttpApiEndpoint.post(
      "toggleReaction",
      "/api/conversation-items/:itemId/reactions/toggle",
      {
        params: Schema.Struct({ itemId: Schema.String }),
        payload: ToggleReactionBody,
        success: ToggleReactionResult,
        error: [WorkspaceNotFoundError, WorkspaceInternalError]
      }
    )
  )
  .add(
    HttpApiEndpoint.get(
      "getChannelSettings",
      "/api/channels/:channelId/settings",
      {
        params: Schema.Struct({ channelId: Schema.String }),
        success: ChannelSettings,
        error: [WorkspaceNotFoundError, WorkspaceInternalError]
      }
    )
  )
  .add(
    HttpApiEndpoint.patch(
      "updateChannelSettings",
      "/api/channels/:channelId/settings",
      {
        params: Schema.Struct({ channelId: Schema.String }),
        payload: ChannelSettingsPatch,
        success: ChannelSettings,
        error: [WorkspaceNotFoundError, WorkspaceInternalError]
      }
    )
  )
  .middleware(WorkspaceAuth) {}
