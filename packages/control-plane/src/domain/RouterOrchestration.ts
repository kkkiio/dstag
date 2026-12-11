import { Context, Effect, Schema } from "effect"
import { DatabaseId } from "./Runtime.js"

/** One routing decision item accepted by the `orchestrator_route` baseline tool. */
export interface RouterRouteDecisionInput {
  readonly kind: "accept" | "attach" | "ignore" | "stop"
  readonly trigger_id: string
  readonly ticket_id?: string
  readonly title?: string
  readonly worktree_name?: string
  readonly acknowledgement?: string
  readonly note?: string
  readonly reason?: string
}

/** Input for the `orchestrator_route` operation. */
export interface RouterRouteInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly decisions: ReadonlyArray<RouterRouteDecisionInput>
}

/** Input for the generic `orchestrator_read` operation. */
export interface RouterReadInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly resource: string
  readonly offset?: number
  readonly limit?: number
}

/** Input for the `orchestrator_eval` operation. */
export interface RouterEvalInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly trigger_id: string
}

/** Input for the `orchestrator_eval_read` operation. */
export interface RouterEvalReadInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly trigger_id: string
  readonly resource:
    "message" | "root" | "parent" | "thread" | "file" | "directory" | "image"
  readonly path?: string
  readonly message_id?: string
  readonly cursor?: string
  readonly image_id?: string
  readonly offset?: number
}

/** One enabled-rule assessment recorded by `orchestrator_eval_decide`. */
export interface RouterRuleAssessment {
  readonly rule_id: string
  readonly matched: boolean
  readonly reason: string
}

/** Direction facts declared by a proactive assessment. */
export interface RouterAssessmentDirection {
  readonly implementation_requested: boolean
  readonly target_basis: "specified" | "existing-standard" | "undetermined"
  readonly requires_design_decision: boolean
  readonly evidence: string
}

/** Input for the `orchestrator_eval_decide` operation. */
export interface RouterEvalDecideInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly trigger_id: string
  readonly decision: "accept" | "ignore" | "unavailable"
  readonly rule_assessments: ReadonlyArray<RouterRuleAssessment>
  readonly direction: RouterAssessmentDirection
  readonly title: string
  readonly worktree_name?: string
  readonly scope: string
  readonly intent_evidence?: string
  readonly acknowledgement?: string
  readonly reason: string
}

/** Input for the `orchestrator_ticket_retry` operation. */
export interface RouterTicketRetryInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly ticket_id: string
}

/** Input for the `orchestrator_ticket_request_status` operation. */
export interface RouterTicketRequestStatusInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly ticket_id: string
}

/** Input for the `orchestrator_ticket_note` operation. */
export interface RouterTicketNoteInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly ticket_id: string
  readonly text: string
}

/** Input for the `orchestrator_trigger_requeue` operation. */
export interface RouterTriggerRequeueInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly trigger_id: string
}

/** Input for the `orchestrator_reply` operation. */
export interface RouterReplyInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly trigger_id?: string
  readonly ticket_id?: string
  readonly purpose: "answer" | "result" | "attention"
  readonly human_action?: string
  readonly text: string
}

/** Input for the `orchestrator_thread_unsubscribe` operation. */
export interface RouterThreadUnsubscribeInput {
  readonly channelId: string
  readonly routerSessionId: string
  readonly thread: string
}

/** A compact ticket card exposed to the router. */
export interface RouterTicketCard {
  readonly ticket_id: string
  readonly title: string
  readonly status: string
  readonly outcome: string | null
  readonly origin_thread_id: string
  readonly origin_trigger_id: string | null
  readonly created_at: string
  readonly updated_at: string
  readonly end_reason: string | null
}

/** A compact trigger card exposed to the router. */
export interface RouterTriggerCard {
  readonly trigger_id: string
  readonly thread_id: string
  readonly source_id: string
  readonly actor: string | null
  readonly human: boolean
  readonly addressed: "mention" | "direct" | null
  readonly at: string
  readonly preview: string
  readonly chars: number
}

/** Output of one route item. */
export interface RouterRouteItemResult {
  readonly trigger_id: string
  readonly kind: string
  readonly decision?: string
  readonly reason?: string
  readonly refused?: string
  readonly ticket?: RouterTicketCard
  readonly ticket_id?: string
}

/** Output of the `orchestrator_route` operation. */
export interface RouterRouteResult {
  readonly results: ReadonlyArray<RouterRouteItemResult>
}

/** Output of the `orchestrator_eval` operation. */
export interface RouterEvalResult {
  readonly trigger_id: string
  readonly eval_id: string
  readonly strength: string
  readonly mode: "auto"
  readonly source: {
    readonly source_id: string
    readonly actor: string | null
    readonly thread: string
    readonly url?: string
  }
  readonly text: string
  readonly chars?: number
  readonly batch?: ReadonlyArray<RouterTriggerCard>
  readonly related_tickets?: ReadonlyArray<RouterTicketCard>
  readonly policy_version: string
  readonly thread: {
    readonly complete: boolean
    readonly messages: ReadonlyArray<
      RouterTriggerCard & { readonly text?: string }
    >
  }
}

/** Output of the `orchestrator_eval_read` operation. */
export interface RouterEvalReadResult {
  readonly resource: string
  readonly text: string
  readonly offset: number
  readonly next_offset: number | null
  readonly next_cursor?: string
}

/** Output of the `orchestrator_eval_decide` operation. */
export interface RouterEvalDecideResult {
  readonly state: string
  readonly reason: string
  readonly ticket_id?: string
}

/** Output of ticket-control operations. */
export interface RouterTicketOperationResult {
  readonly reason: string
  readonly ticket_id: string
  readonly ticket?: RouterTicketCard
  readonly assignment_id?: string
  readonly requested?: boolean
}

/** Output of the `orchestrator_trigger_requeue` operation. */
export interface RouterTriggerRequeueResult {
  readonly queued: boolean
}

/** Output of the `orchestrator_reply` operation. */
export interface RouterReplyResult {
  readonly status: string
  readonly outbox_message_id: string
}

/** Output of the `orchestrator_thread_unsubscribe` operation. */
export interface RouterThreadUnsubscribeResult {
  readonly removed: boolean
  readonly thread: string
}

/** A Router orchestration validation, authorization, or persistence failure. */
export class RouterOrchestrationError extends Schema.TaggedError<RouterOrchestrationError>()(
  "RouterOrchestrationError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

/** Operation-centric control-plane service invoked by Router agent tools. */
export class RouterOrchestration extends Context.Service<
  RouterOrchestration,
  {
    read(
      input: RouterReadInput
    ): Effect.Effect<unknown, RouterOrchestrationError>
    route(
      input: RouterRouteInput
    ): Effect.Effect<RouterRouteResult, RouterOrchestrationError>
    eval(
      input: RouterEvalInput
    ): Effect.Effect<RouterEvalResult, RouterOrchestrationError>
    evalRead(
      input: RouterEvalReadInput
    ): Effect.Effect<RouterEvalReadResult, RouterOrchestrationError>
    evalDecide(
      input: RouterEvalDecideInput
    ): Effect.Effect<RouterEvalDecideResult, RouterOrchestrationError>
    ticketRetry(
      input: RouterTicketRetryInput
    ): Effect.Effect<RouterTicketOperationResult, RouterOrchestrationError>
    ticketRequestStatus(
      input: RouterTicketRequestStatusInput
    ): Effect.Effect<RouterTicketOperationResult, RouterOrchestrationError>
    ticketNote(
      input: RouterTicketNoteInput
    ): Effect.Effect<RouterTicketOperationResult, RouterOrchestrationError>
    triggerRequeue(
      input: RouterTriggerRequeueInput
    ): Effect.Effect<RouterTriggerRequeueResult, RouterOrchestrationError>
    reply(
      input: RouterReplyInput
    ): Effect.Effect<RouterReplyResult, RouterOrchestrationError>
    threadUnsubscribe(
      input: RouterThreadUnsubscribeInput
    ): Effect.Effect<RouterThreadUnsubscribeResult, RouterOrchestrationError>
  }
>()("dstag/control-plane/RouterOrchestration") {}

export const RouterOrchestrationDatabaseId = DatabaseId
