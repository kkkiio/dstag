import { Context, Effect, Schema } from "effect"
import type { DecisionKind, SessionLogEntryType } from "./Runtime.js"

const decisionReason = Schema.optionalKey(Schema.Array(Schema.String))

/**
 * Validates an `ignore` decision returned by a Router.
 *
 * `reason` is optional structured audit context. It is stored on the Decision
 * row and does not create work.
 */
export const IgnoreRouterDecision = Schema.Struct({
  kind: Schema.Literal("ignore"),
  reason: decisionReason
})
export type IgnoreRouterDecision = typeof IgnoreRouterDecision.Type

/**
 * Validates an `unavailable` decision returned by a Router.
 *
 * The Router uses this kind when it cannot make a useful judgment from the
 * supplied batch. It is not used for malformed responses; malformed responses
 * are control-plane validation failures.
 */
export const UnavailableRouterDecision = Schema.Struct({
  kind: Schema.Literal("unavailable"),
  reason: decisionReason
})
export type UnavailableRouterDecision = typeof UnavailableRouterDecision.Type

/**
 * Validates an `accept` decision returned by a Router.
 *
 * `title` becomes the Ticket title, `scope` becomes the Mandate scope, and
 * `summary` is preserved in Mandate/Input audit context for downstream workers.
 */
export const AcceptRouterDecision = Schema.Struct({
  kind: Schema.Literal("accept"),
  title: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  scope: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
  reason: decisionReason
})
export type AcceptRouterDecision = typeof AcceptRouterDecision.Type

/**
 * Validates the first structured Router decision contract.
 *
 * The response body must be exactly one JSON object matching one of the three
 * variants. `reopen` and `stop` remain database-level decision kinds but are
 * intentionally absent from this first contract because they require target
 * selection semantics that are not yet implemented.
 */
export const RouterDecision = Schema.Union([
  AcceptRouterDecision,
  IgnoreRouterDecision,
  UnavailableRouterDecision
])
export type RouterDecision = typeof RouterDecision.Type

/**
 * Instruction passed to the narrow Router evaluation port.
 *
 * The instruction deliberately requires response-text JSON rather than a tool
 * invocation. Future pi-agent-core tool calling can carry the same validated
 * contract without changing control-plane persistence semantics.
 */
export const routerDecisionInstruction = `Evaluate the supplied trigger batch as one thread-scoped routing decision.
Return exactly one JSON object and no markdown, prose, or surrounding text.
Valid shapes are:
{"kind":"ignore","reason":["short reason"]}
{"kind":"unavailable","reason":["short reason"]}
{"kind":"accept","title":"short ticket title","scope":"bounded mandate scope","summary":"worker-facing summary","reason":["short reason"]}
Use accept only when delegated ticket work should be created. Use ignore when no action is needed. Use unavailable when the batch cannot be judged. Do not return reopen or stop in this version.`

/**
 * A typed trigger projection delivered to the narrow Router evaluation port.
 *
 * The shape intentionally matches the fields needed by the agents-router
 * prompt renderer while remaining independent of that package.
 */
export interface RouterEvaluationInput {
  readonly id: string
  readonly kind: "trigger"
  readonly text: string
  readonly threadId: string
  readonly sourceId: string
  readonly occurredAt: string
  readonly human?: boolean
  readonly context?: boolean
}

/**
 * One Pi-aligned SessionLogs projection returned by a Router evaluation.
 *
 * Implementations project provider-specific runtime events before returning
 * these entries. `entryId` must be unique within the control-plane router
 * session. `rawData` is the projected Pi-shaped entry persisted in
 * `session_logs.raw_data`; exact untrimmed runtime content belongs in the
 * runtime journal. Entries are returned in append order, while durable
 * sequence numbers are assigned by the control plane because one logical
 * router session can span multiple evaluations.
 *
 * Custom entries must set `customType`, and non-custom entries must not set
 * it. When `truncated` is true, `truncation` should describe the projection
 * policy. Entries that violate these constraints are rejected by persistence
 * and roll back the owning thread evaluation transaction.
 */
export interface RouterEvaluationSessionLog {
  readonly entryId: string
  readonly parentEntryId?: string | null
  readonly entryType: SessionLogEntryType
  readonly customType?: string | null
  readonly role?: string | null
  readonly content?: string | null
  readonly rawData: Schema.JsonObject
  readonly truncated?: boolean
  readonly truncation?: Schema.JsonObject | null
  readonly entryAt?: string
}

/** Input for one thread-scoped Router evaluation. */
export interface EvaluateRouterThread {
  readonly channelId: string
  readonly routerSessionId: string
  readonly threadId: string
  readonly inputs: ReadonlyArray<RouterEvaluationInput>
  readonly instruction: string
}

/** Raw response text plus Pi-aligned execution log projections from one Router evaluation. */
export interface RouterThreadEvaluation {
  readonly responseText: string
  readonly sessionLogs: ReadonlyArray<RouterEvaluationSessionLog>
}

/** A narrow Router evaluation failure. */
export class RouterEvaluatorError extends Schema.TaggedError<RouterEvaluatorError>()(
  "RouterEvaluatorError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

/**
 * Narrow injected port used by RouterControlPlane to evaluate one thread batch.
 *
 * Implementations may adapt an active agents-router `RouterAgent` session or a
 * test fake. The port receives only DTOs and returns text plus Pi-aligned log
 * projections; it has no database access and cannot directly mutate
 * control-plane state.
 */
export class RouterEvaluator extends Context.Service<
  RouterEvaluator,
  {
    evaluate(
      input: EvaluateRouterThread
    ): Effect.Effect<RouterThreadEvaluation, RouterEvaluatorError>
  }
>()("ds-tag/control-plane/RouterEvaluator") {}

/** Configuration for SQL-backed Router control-plane processing. */
export interface RouterControlPlaneConfig {
  readonly policyVersion: string
  readonly threadLimit?: number
  readonly triggerLimitPerThread?: number
  /**
   * When true, a thread whose evaluation or persistence fails produces a
   * `failed` thread outcome instead of failing the whole pass, so one
   * poisoned thread cannot starve the remaining candidates. The failed
   * thread's triggers stay unevaluated and are retried by a later pass.
   */
  readonly isolateThreadFailures?: boolean
}

/**
 * Input for one deterministic unevaluated-trigger processing pass.
 *
 * Both identifiers are control-plane database identity values encoded as
 * decimal strings. `routerSessionId` is the `agent_sessions` row id, not a
 * pi-agent-core RuntimeSession id or journal id.
 */
export interface ProcessUnevaluatedTriggers {
  readonly channelId: string
  readonly routerSessionId: string
}

/** Persistence outcome for one candidate thread. */
export interface RouterControlPlaneThreadOutcome {
  readonly threadId: string
  readonly status: "decided" | "already-evaluated" | "failed"
  readonly triggerIds: ReadonlyArray<string>
  readonly evalId?: string
  readonly decisionId?: string
  readonly decisionKind?: DecisionKind
  readonly ticketId?: string
  readonly assignmentId?: string
  readonly errorMessage?: string
}

/** Summary returned after one unevaluated-trigger processing pass. */
export interface RouterControlPlaneSummary {
  readonly candidateThreads: number
  readonly decidedThreads: number
  readonly failedThreads: number
  readonly triggersEvaluated: number
  readonly ticketsCreated: number
  readonly assignmentsCreated: number
  readonly outcomes: ReadonlyArray<RouterControlPlaneThreadOutcome>
}

/** A Router control-plane validation, evaluation, or persistence failure. */
export class RouterControlPlaneError extends Schema.TaggedError<RouterControlPlaneError>()(
  "RouterControlPlaneError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

/**
 * Control-plane service that interprets structured Router decisions.
 *
 * The implementation identifies threads holding at least one unevaluated
 * addressed trigger, batches each thread's unevaluated triggers (unaddressed
 * triggers participate as context), delegates evaluation to
 * `RouterEvaluator`, validates the structured decision, and transactionally
 * records the Eval/Decision chain. Accepted decisions create Mandate, Ticket,
 * initial trigger Inputs, the origin Thread subscription, and a pending
 * Assignment for scheduler dispatch. No external replies are performed here.
 */
export class RouterControlPlane extends Context.Service<
  RouterControlPlane,
  {
    processUnevaluated(
      input: ProcessUnevaluatedTriggers
    ): Effect.Effect<RouterControlPlaneSummary, RouterControlPlaneError>
  }
>()("ds-tag/control-plane/RouterControlPlane") {}
