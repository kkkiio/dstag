import { Context, Effect, Layer, Schedule, Schema, type Duration } from "effect"

export type SchedulerAssignmentState = "pending" | "running" | "ended"

export type SchedulerInputKind =
  "trigger" | "policy_changed" | "reopen" | "resumed" | "text" | "note"

export interface SchedulerInput {
  readonly id: string
  readonly kind: SchedulerInputKind
  readonly text: string
  readonly human?: boolean
  readonly context?: boolean
}

export interface WorkerBinding {
  readonly type: string
  readonly id: string
}

export interface SchedulerAssignment {
  readonly assignmentId: string
  readonly ticketId: string
  readonly title: string
  readonly mandateScope: string
  readonly state: SchedulerAssignmentState
  readonly worker?: WorkerBinding
  readonly inputs: ReadonlyArray<SchedulerInput>
  readonly options?: Readonly<Record<string, unknown>>
  readonly cursor?: string
}

export type WorkerReportState =
  "progress" | "waiting" | "ready" | "blocked" | "failed" | "dropped"

export interface WorkerReport {
  readonly state: WorkerReportState
  readonly summary: string
  readonly question?: string | null
  readonly askedBy?: string
  readonly answers?: string
}

export type WorkerStatus =
  "running" | "waiting" | "suspended" | "finished" | "failed"

export interface WorkerMessage {
  readonly eventId: string
  readonly source: "worker" | "user" | "system"
  readonly text: string
  readonly createdAt: number
  readonly raw?: unknown
}

export interface WorkerObservation {
  readonly status: WorkerStatus
  readonly report?: WorkerReport
  readonly messages: ReadonlyArray<WorkerMessage>
  readonly cursor?: string
  readonly raw?: unknown
}

export interface StartWorkerAssignment {
  readonly assignmentId: string
  readonly ticketId: string
  readonly title: string
  readonly mandateScope: string
  readonly inputs: ReadonlyArray<SchedulerInput>
  readonly options?: Readonly<Record<string, unknown>>
}

export interface WorkerStart {
  readonly binding: WorkerBinding
  readonly raw?: unknown
}

export class WorkerAgentError extends Schema.TaggedError<WorkerAgentError>()(
  "WorkerAgentError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export class WorkerAgent extends Context.Service<
  WorkerAgent,
  {
    start(
      input: StartWorkerAssignment
    ): Effect.Effect<WorkerStart, WorkerAgentError>
    send(
      binding: WorkerBinding,
      input: SchedulerInput
    ): Effect.Effect<void, WorkerAgentError>
    observe(
      binding: WorkerBinding,
      cursor?: string
    ): Effect.Effect<WorkerObservation, WorkerAgentError>
    terminate(binding: WorkerBinding): Effect.Effect<void, WorkerAgentError>
  }
>()("ds-tag/agents-scheduler/WorkerAgent") {}

export class SchedulerStoreError extends Schema.TaggedError<SchedulerStoreError>()(
  "SchedulerStoreError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export interface MarkAssignmentStarted {
  readonly assignmentId: string
  readonly binding: WorkerBinding
  readonly inputIds: ReadonlyArray<string>
}

export interface MarkInputsDelivered {
  readonly assignmentId: string
  readonly inputIds: ReadonlyArray<string>
}

export interface RecordWorkerObservation {
  readonly assignmentId: string
  readonly observation: WorkerObservation
}

export interface RecordWorkerFailure {
  readonly assignmentId: string
  readonly operation: string
  readonly message: string
}

export class AssignmentStore extends Context.Service<
  AssignmentStore,
  {
    listActive(): Effect.Effect<
      ReadonlyArray<SchedulerAssignment>,
      SchedulerStoreError
    >
    markStarted(
      input: MarkAssignmentStarted
    ): Effect.Effect<void, SchedulerStoreError>
    markInputsDelivered(
      input: MarkInputsDelivered
    ): Effect.Effect<void, SchedulerStoreError>
    recordObservation(
      input: RecordWorkerObservation
    ): Effect.Effect<void, SchedulerStoreError>
    recordWorkerFailure(
      input: RecordWorkerFailure
    ): Effect.Effect<void, SchedulerStoreError>
  }
>()("ds-tag/agents-scheduler/AssignmentStore") {}

export interface SchedulerConfig {
  readonly pollInterval: Duration.Input
}

export interface AssignmentSyncOutcome {
  readonly assignmentId: string
  readonly started: boolean
  readonly observed: boolean
  readonly deliveredInputIds: ReadonlyArray<string>
  readonly failure?: string
}

export interface SchedulerSyncSummary {
  readonly total: number
  readonly started: number
  readonly observed: number
  readonly deliveredInputs: number
  readonly failed: number
  readonly outcomes: ReadonlyArray<AssignmentSyncOutcome>
}

const emptyOutcome = (assignmentId: string): AssignmentSyncOutcome => ({
  assignmentId,
  started: false,
  observed: false,
  deliveredInputIds: []
})

export class AgentsScheduler extends Context.Service<
  AgentsScheduler,
  {
    syncOnce(): Effect.Effect<SchedulerSyncSummary, SchedulerStoreError>
    readonly run: Effect.Effect<void>
  }
>()("ds-tag/agents-scheduler/AgentsScheduler") {
  static readonly layer = (
    config: SchedulerConfig
  ): Layer.Layer<AgentsScheduler, never, WorkerAgent | AssignmentStore> =>
    Layer.effect(
      AgentsScheduler,
      Effect.gen(function* () {
        const worker = yield* WorkerAgent
        const store = yield* AssignmentStore

        const failAssignment = (
          assignmentId: string,
          error: WorkerAgentError
        ) =>
          store
            .recordWorkerFailure({
              assignmentId,
              operation: error.operation,
              message: error.message
            })
            .pipe(
              Effect.as({
                ...emptyOutcome(assignmentId),
                failure: error.message
              } satisfies AssignmentSyncOutcome)
            )

        const synchronize = (
          assignment: SchedulerAssignment
        ): Effect.Effect<
          AssignmentSyncOutcome,
          WorkerAgentError | SchedulerStoreError
        > =>
          Effect.gen(function* () {
            if (assignment.state === "ended") {
              return emptyOutcome(assignment.assignmentId)
            }

            if (assignment.state === "pending") {
              const started = yield* worker.start({
                assignmentId: assignment.assignmentId,
                ticketId: assignment.ticketId,
                title: assignment.title,
                mandateScope: assignment.mandateScope,
                inputs: assignment.inputs,
                options: assignment.options
              })
              const inputIds = assignment.inputs.map((input) => input.id)
              yield* store.markStarted({
                assignmentId: assignment.assignmentId,
                binding: started.binding,
                inputIds
              })
              return {
                ...emptyOutcome(assignment.assignmentId),
                started: true,
                deliveredInputIds: inputIds
              }
            }

            if (!assignment.worker) {
              return yield* new WorkerAgentError({
                operation: "sync",
                message: `Running assignment ${assignment.assignmentId} has no worker binding`
              })
            }

            const deliveredInputIds: Array<string> = []
            for (const input of assignment.inputs) {
              yield* worker.send(assignment.worker, input)
              yield* store.markInputsDelivered({
                assignmentId: assignment.assignmentId,
                inputIds: [input.id]
              })
              deliveredInputIds.push(input.id)
            }

            const observation = yield* worker.observe(
              assignment.worker,
              assignment.cursor
            )
            yield* store.recordObservation({
              assignmentId: assignment.assignmentId,
              observation
            })

            return {
              ...emptyOutcome(assignment.assignmentId),
              observed: true,
              deliveredInputIds
            }
          })

        const synchronizeSafely = (assignment: SchedulerAssignment) =>
          synchronize(assignment).pipe(
            Effect.catchTag("WorkerAgentError", (error) =>
              failAssignment(assignment.assignmentId, error)
            )
          )

        const syncOnce = Effect.fn("AgentsScheduler.syncOnce")(function* () {
          const assignments = yield* store.listActive()
          const outcomes = yield* Effect.forEach(
            assignments,
            synchronizeSafely,
            { concurrency: 1 }
          )

          return {
            total: outcomes.length,
            started: outcomes.filter((outcome) => outcome.started).length,
            observed: outcomes.filter((outcome) => outcome.observed).length,
            deliveredInputs: outcomes.reduce(
              (count, outcome) => count + outcome.deliveredInputIds.length,
              0
            ),
            failed: outcomes.filter((outcome) => outcome.failure !== undefined)
              .length,
            outcomes
          } satisfies SchedulerSyncSummary
        })

        const run = syncOnce().pipe(
          Effect.catch((error) =>
            Effect.logError("Assignment scheduler tick failed", error).pipe(
              Effect.asVoid
            )
          ),
          Effect.repeat(Schedule.spaced(config.pollInterval)),
          Effect.asVoid
        )

        return AgentsScheduler.of({
          syncOnce,
          run
        })
      })
    )
}
