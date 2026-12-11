import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import {
  WorkerScheduler,
  AssignmentStore,
  WorkerAgent,
  WorkerAgentError,
  type MarkAssignmentStarted,
  type MarkInputsDelivered,
  type RecordWorkerFailure,
  type RecordWorkerObservation,
  type SchedulerAssignment,
  type SchedulerInput,
  type WorkerObservation
} from "../src/index.js"

const input = (id: string): SchedulerInput => ({
  id,
  kind: "text",
  text: `input ${id}`
})

const makeStore = (initial: ReadonlyArray<SchedulerAssignment>) =>
  Effect.gen(function* () {
    const assignments = yield* Ref.make<Array<SchedulerAssignment>>([
      ...initial
    ])
    const observations = yield* Ref.make<Array<RecordWorkerObservation>>([])
    const failures = yield* Ref.make<Array<RecordWorkerFailure>>([])

    const update = (
      assignmentId: string,
      f: (assignment: SchedulerAssignment) => SchedulerAssignment
    ) =>
      Ref.update(assignments, (current) =>
        current.map((assignment) =>
          assignment.assignmentId === assignmentId ? f(assignment) : assignment
        )
      )

    const service = AssignmentStore.of({
      listActive: () => Ref.get(assignments),
      markStarted: (input: MarkAssignmentStarted) =>
        update(input.assignmentId, (assignment) => ({
          ...assignment,
          state: "running",
          worker: input.binding,
          inputs: assignment.inputs.filter(
            (item) => !input.inputIds.includes(item.id)
          )
        })),
      markInputsDelivered: (input: MarkInputsDelivered) =>
        update(input.assignmentId, (assignment) => ({
          ...assignment,
          inputs: assignment.inputs.filter(
            (item) => !input.inputIds.includes(item.id)
          )
        })),
      recordObservation: (input: RecordWorkerObservation) =>
        Effect.gen(function* () {
          yield* Ref.update(observations, (current) => [...current, input])
          yield* update(input.assignmentId, (assignment) => ({
            ...assignment,
            cursor: input.observation.cursor ?? assignment.cursor
          }))
        }),
      recordWorkerFailure: (input: RecordWorkerFailure) =>
        Ref.update(failures, (current) => [...current, input])
    })

    return {
      service,
      layer: Layer.succeed(AssignmentStore, service),
      assignments,
      observations,
      failures
    }
  })

const makeWorker = (observation: WorkerObservation) =>
  Effect.gen(function* () {
    const started = yield* Ref.make<Array<string>>([])
    const sent = yield* Ref.make<Array<string>>([])

    const service = WorkerAgent.of({
      start: (startInput) =>
        Ref.update(started, (current) => [
          ...current,
          startInput.mandateScope
        ]).pipe(
          Effect.as({
            binding: { type: "devin", id: "devin-test" },
            raw: { startInput }
          })
        ),
      send: (_binding, sendInput) =>
        Ref.update(sent, (current) => [...current, sendInput.id]),
      observe: () => Effect.succeed(observation),
      terminate: () => Effect.void
    })

    return {
      service,
      layer: Layer.succeed(WorkerAgent, service),
      started,
      sent
    }
  })

const runSyncOnce = (
  assignments: ReadonlyArray<SchedulerAssignment>,
  observation: WorkerObservation
) =>
  Effect.gen(function* () {
    const store = yield* makeStore(assignments)
    const worker = yield* makeWorker(observation)
    const schedulerLayer = WorkerScheduler.layer({
      pollInterval: "1 seconds"
    }).pipe(Layer.provide([worker.layer, store.layer]))

    const summary = yield* Effect.gen(function* () {
      const scheduler = yield* WorkerScheduler
      return yield* scheduler.syncOnce()
    }).pipe(Effect.provide(schedulerLayer))

    return {
      summary,
      store,
      worker
    }
  })

describe("WorkerScheduler", () => {
  it.effect(
    "starts a pending assignment and marks its initial inputs delivered",
    () =>
      Effect.gen(function* () {
        const { summary, store, worker } = yield* runSyncOnce(
          [
            {
              assignmentId: "assignment-1",
              ticketId: "ticket-1",
              title: "Investigate",
              mandateScope: "Investigate the issue",
              state: "pending",
              inputs: [input("input-1")]
            }
          ],
          {
            status: "running",
            messages: []
          }
        )

        assert.strictEqual(summary.started, 1)
        assert.strictEqual(summary.deliveredInputs, 1)
        assert.deepStrictEqual(yield* Ref.get(worker.started), [
          "Investigate the issue"
        ])
        assert.deepStrictEqual(yield* Ref.get(store.assignments), [
          {
            assignmentId: "assignment-1",
            ticketId: "ticket-1",
            title: "Investigate",
            mandateScope: "Investigate the issue",
            state: "running",
            worker: { type: "devin", id: "devin-test" },
            inputs: []
          }
        ])
      })
  )

  it.effect("delivers new inputs and records a worker observation", () =>
    Effect.gen(function* () {
      const { summary, store, worker } = yield* runSyncOnce(
        [
          {
            assignmentId: "assignment-1",
            ticketId: "ticket-1",
            title: "Investigate",
            mandateScope: "Investigate the issue",
            state: "running",
            worker: { type: "devin", id: "devin-test" },
            inputs: [input("input-2")],
            cursor: "cursor-0"
          }
        ],
        {
          status: "finished",
          report: { state: "ready", summary: "done" },
          messages: [],
          cursor: "cursor-1"
        }
      )

      assert.strictEqual(summary.observed, 1)
      assert.strictEqual(summary.deliveredInputs, 1)
      assert.deepStrictEqual(yield* Ref.get(worker.sent), ["input-2"])
      const observations = yield* Ref.get(store.observations)
      assert.strictEqual(observations.length, 1)
      assert.strictEqual(observations[0]?.observation.cursor, "cursor-1")
      assert.strictEqual(
        (yield* Ref.get(store.assignments))[0]?.cursor,
        "cursor-1"
      )
    })
  )

  it.effect("records worker failures without failing the whole tick", () =>
    Effect.gen(function* () {
      const store = yield* makeStore([
        {
          assignmentId: "assignment-1",
          ticketId: "ticket-1",
          title: "Investigate",
          mandateScope: "Investigate the issue",
          state: "pending",
          inputs: []
        }
      ])
      const failingWorker = WorkerAgent.of({
        start: () =>
          Effect.fail(
            new WorkerAgentError({
              operation: "start",
              message: "devin unavailable"
            })
          ),
        send: () => Effect.void,
        observe: () =>
          Effect.fail(
            new WorkerAgentError({
              operation: "observe",
              message: "not implemented"
            })
          ),
        terminate: () => Effect.void
      })
      const schedulerLayer = WorkerScheduler.layer({
        pollInterval: "1 seconds"
      }).pipe(
        Layer.provide([Layer.succeed(WorkerAgent, failingWorker), store.layer])
      )

      const summary = yield* Effect.gen(function* () {
        const scheduler = yield* WorkerScheduler
        return yield* scheduler.syncOnce()
      }).pipe(Effect.provide(schedulerLayer))

      assert.strictEqual(summary.failed, 1)
      assert.deepStrictEqual(
        (yield* Ref.get(store.failures)).map((failure) => failure.message),
        ["devin unavailable"]
      )
    })
  )
})
