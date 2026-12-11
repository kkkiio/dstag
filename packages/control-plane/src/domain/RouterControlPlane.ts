import { Context, Effect, Schema } from "effect"
import type { DecisionKind, SessionLogEntryType } from "./Runtime.js"

/**
 * Baseline instruction passed to the narrow Router evaluation port.
 *
 * The instruction states the operation-centric contract: domain effects are
 * recorded only through control-plane operations invoked while the agent run
 * is active, and the final response text is a non-authoritative report.
 * Integrations may extend or replace this instruction; control-plane
 * persistence semantics do not depend on its wording.
 */
export const routerOperationInstruction = `Evaluate the supplied trigger batch for one thread.
Record every routing outcome through the control-plane operations available to you while this run is active; your final response text is only a report and is never authoritative.
Use an accept decision when delegated ticket work should be created, attach when the batch belongs to an existing open ticket, ignore when no action is needed, stop when an existing ticket should end, and unavailable when the batch cannot be judged.
If the run ends without recording a decision, the control plane records a fallback unavailable decision.`

/**
 * A typed trigger projection delivered to the narrow Router evaluation port.
 *
 * The shape intentionally matches the fields needed by the router-agent
 * prompt renderer while remaining independent of that package.
 */
export interface RouterEvaluationInput {
  readonly id: string
  readonly kind: "trigger"
  readonly text: string
  readonly threadId: string
  readonly sourceId: string
  readonly occurredAt: string
  readonly actor?: string | null
  readonly addressed?: "mention" | "direct" | null
  readonly url?: string | null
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
 * policy. Entries that violate these constraints are rejected by persistence.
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

/**
 * Input for one thread-scoped Router evaluation.
 *
 * `evalId` identifies the eval row claimed by the control plane before the
 * run starts. The router records decisions for this eval through
 * `RouterOrchestration` operations while the run is active.
 */
export interface EvaluateRouterThread {
  readonly channelId: string
  readonly routerSessionId: string
  readonly threadId: string
  readonly evalId: string
  readonly primaryTriggerId: string
  readonly strength: "explicit" | "inferred"
  readonly inputs: ReadonlyArray<RouterEvaluationInput>
  readonly instruction: string
}

/**
 * Raw response text plus Pi-aligned execution log projections from one Router evaluation.
 *
 * `responseText` is a report or log of the run. It is never interpreted as a
 * routing decision by the control plane.
 */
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
 * Implementations may adapt an active router-agent session or a test fake.
 * The port receives only DTOs and returns report text plus Pi-aligned log
 * projections; it has no database access of its own. Domain effects are
 * expected to be recorded through `RouterOrchestration` operations during the
 * run, typically by the agent's tool calls.
 */
export class RouterEvaluator extends Context.Service<
  RouterEvaluator,
  {
    evaluate(
      input: EvaluateRouterThread
    ): Effect.Effect<RouterThreadEvaluation, RouterEvaluatorError>
  }
>()("dstag/control-plane/RouterEvaluator") {}

/** Configuration for SQL-backed Router control-plane processing. */
export interface RouterControlPlaneConfig {
  readonly policyVersion: string
  readonly threadLimit?: number
  readonly triggerLimitPerThread?: number
  /**
   * Seconds after which an active eval whose run never finished is expired by
   * the sweep, making its triggers candidates again. Defaults to 300.
   */
  readonly evalDeadlineSeconds?: number
  /**
   * When true, a thread whose evaluation or persistence fails produces a
   * `failed` thread outcome instead of failing the whole pass, so one
   * poisoned thread cannot starve the remaining candidates.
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

/**
 * Persistence outcome for one candidate thread.
 *
 * `decided` means a decision row exists for the claimed eval, whether it was
 * recorded by the router through operations or by the control-plane fallback.
 * `fallback` is true when the fallback path recorded the decision because the
 * run ended without one. `expired` means the eval lost its deadline or was
 * cancelled while the run was in flight, so no decision could be recorded and
 * the triggers become candidates again. `failed` means the pass could not
 * reach a durable outcome for the thread at all.
 */
export interface RouterControlPlaneThreadOutcome {
  readonly threadId: string
  readonly status: "decided" | "already-evaluated" | "expired" | "failed"
  readonly triggerIds: ReadonlyArray<string>
  readonly evalId?: string
  readonly decisionId?: string
  readonly decisionKind?: DecisionKind
  readonly ticketId?: string
  readonly assignmentId?: string
  readonly fallback?: boolean
  readonly errorMessage?: string
}

/** Summary returned after one unevaluated-trigger processing pass. */
export interface RouterControlPlaneSummary {
  readonly candidateThreads: number
  readonly decidedThreads: number
  readonly failedThreads: number
  readonly expiredEvals: number
  readonly triggersEvaluated: number
  readonly subscriptionInputsCreated: number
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
 * Control-plane service that claims thread evals and supervises Router runs.
 *
 * The implementation identifies threads holding at least one unevaluated
 * addressed trigger, expires stale active evals, and for each candidate
 * thread claims an eval in a short transaction (locking the thread, linking
 * the batch through `eval_triggers`, and setting the deadline) before any
 * model call. The evaluator runs outside database transactions; domain
 * effects are recorded by the router itself through `RouterOrchestration`
 * operations. After the run, session log projections are appended in a short
 * transaction. When the run ends without a decision for a still-active eval,
 * the control plane records a fallback `unavailable` decision so triggers are
 * not silently dropped; when the eval expired or was cancelled mid-run no
 * decision is possible and the triggers become candidates again.
 */
export class RouterControlPlane extends Context.Service<
  RouterControlPlane,
  {
    processUnevaluated(
      input: ProcessUnevaluatedTriggers
    ): Effect.Effect<RouterControlPlaneSummary, RouterControlPlaneError>
  }
>()("dstag/control-plane/RouterControlPlane") {}
