import {
  WorkerAgent,
  WorkerAgentError,
  type SchedulerInput,
  type StartWorkerAssignment,
  type WorkerBinding,
  type WorkerMessage,
  type WorkerObservation
} from "@ds-tag/agents-scheduler"
import { Effect, Layer } from "effect"

interface LocalWorkerState {
  readonly assignment: StartWorkerAssignment
  readonly deliveredInputs: Array<string>
  observations: number
}

const workerError = (operation: string) => (cause: unknown) =>
  new WorkerAgentError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const message = (
  bindingId: string,
  index: number,
  text: string,
  createdAt: number
): WorkerMessage => ({
  eventId: `${bindingId}-message-${index}`,
  source: "worker",
  text,
  createdAt
})

/**
 * Simulated `WorkerAgent` for local development and end-to-end tests.
 *
 * Started assignments run fully in-process. The first `observe` reports
 * `running`/`progress`; once `finishAfterObservations` observations have been
 * recorded the worker reports `finished` with a `ready` report and a
 * deterministic completion message summarizing the title, mandate, and how
 * many inputs were delivered. The real scheduler persistence path
 * (`markStarted`, `recordObservation`, worker `session_logs`) is exercised
 * unchanged.
 */
export const localWorkerLayer = (options?: {
  readonly finishAfterObservations?: number
}): Layer.Layer<WorkerAgent> => {
  const finishAfter = Math.max(1, options?.finishAfterObservations ?? 2)
  return Layer.succeed(
    WorkerAgent,
    (() => {
      const states = new Map<string, LocalWorkerState>()

      const requireState = (
        binding: WorkerBinding,
        operation: string
      ): Effect.Effect<LocalWorkerState, WorkerAgentError> =>
        Effect.suspend(() => {
          const state = states.get(binding.id)
          return state === undefined
            ? Effect.fail(
                new WorkerAgentError({
                  operation,
                  message: `Local worker ${binding.id} does not exist`
                })
              )
            : Effect.succeed(state)
        })

      return WorkerAgent.of({
        start: (input) =>
          Effect.try({
            try: () => {
              const binding: WorkerBinding = {
                type: "local",
                id: `local-${input.assignmentId}`
              }
              states.set(binding.id, {
                assignment: input,
                deliveredInputs: [],
                observations: 0
              })
              return {
                binding,
                raw: { simulated: true, assignmentId: input.assignmentId }
              }
            },
            catch: workerError("start")
          }),

        send: (binding, input: SchedulerInput) =>
          Effect.gen(function* () {
            const state = yield* requireState(binding, "send")
            state.deliveredInputs.push(input.text)
          }),

        observe: (binding, cursor) =>
          Effect.gen(function* () {
            const state = yield* requireState(binding, "observe")
            state.observations += 1
            const n = state.observations
            const inputCount =
              state.assignment.inputs.length + state.deliveredInputs.length
            const now = Date.now()
            const previousCursor =
              cursor === undefined ? 0 : Number(cursor.split("-").pop() ?? 0)
            const nextCursor = previousCursor + 1

            if (n < finishAfter) {
              return {
                status: "running",
                report: {
                  state: "progress",
                  summary: `Working on "${state.assignment.title}" (${inputCount} input${inputCount === 1 ? "" : "s"})`
                },
                messages: [
                  message(
                    binding.id,
                    n,
                    `Started work on "${state.assignment.title}" within mandate: ${state.assignment.mandateScope}`,
                    now
                  )
                ],
                cursor: `${binding.id}-cursor-${nextCursor}`,
                raw: { simulated: true, observation: n }
              } satisfies WorkerObservation
            }

            return {
              status: "finished",
              report: {
                state: "ready",
                summary: `Completed "${state.assignment.title}"`
              },
              messages: [
                message(
                  binding.id,
                  n,
                  `Finished "${state.assignment.title}". Simulated worker processed ${inputCount} input${inputCount === 1 ? "" : "s"} for mandate: ${state.assignment.mandateScope}`,
                  now
                )
              ],
              cursor: `${binding.id}-cursor-${nextCursor}`,
              raw: { simulated: true, observation: n }
            } satisfies WorkerObservation
          }),

        terminate: (binding) =>
          Effect.sync(() => {
            states.delete(binding.id)
          })
      })
    })()
  )
}
