import { assert, describe, it } from "@effect/vitest"
import { WorkerAgent } from "@ds-tag/agents-scheduler"
import { Deferred, Effect, Queue, Ref, Scope } from "effect"
import {
  DevinAcpError,
  devinAcpWorkerAgentWithConnector,
  normalizeAcpModel,
  type DevinAcpConnection,
  type DevinAcpConnector,
  type DevinAcpNotification
} from "../src/index.js"

interface FakeCall {
  readonly method: string
  readonly params: unknown
}

type FakeHandler = (context: {
  readonly method: string
  readonly params: unknown
  readonly push: (notification: DevinAcpNotification) => boolean
}) => unknown

interface FakeConnection {
  readonly calls: Array<FakeCall>
  readonly updates: Queue.Queue<DevinAcpNotification>
  readonly closed: Ref.Ref<boolean>
  readonly push: (notification: DevinAcpNotification) => boolean
  readonly close: Effect.Effect<void>
}

const isEffect = (
  value: unknown
): value is Effect.Effect<unknown, DevinAcpError> => Effect.isEffect(value)

const makeFakeConnector = (handler: FakeHandler) => {
  const connections: Array<FakeConnection> = []
  const connector: DevinAcpConnector = () =>
    Effect.gen(function* () {
      const updates = yield* Queue.unbounded<DevinAcpNotification>()
      const closed = yield* Ref.make(false)
      const calls: Array<FakeCall> = []
      const push = (notification: DevinAcpNotification) =>
        Queue.offerUnsafe(updates, notification)
      const send: DevinAcpConnection["send"] = (method, params) =>
        Effect.gen(function* () {
          calls.push({ method, params })
          if (yield* Ref.get(closed)) {
            return yield* new DevinAcpError({
              operation: method,
              message: "fake connection is closed"
            })
          }
          return {
            await: Effect.suspend(() => {
              const result = handler({ method, params, push })
              if (isEffect(result)) return result
              if (result instanceof DevinAcpError) return Effect.fail(result)
              return Effect.succeed(result)
            })
          }
        })
      const connection: DevinAcpConnection = {
        updates,
        send,
        request: (method, params) =>
          Effect.flatMap(send(method, params), (handle) => handle.await),
        notify: (method, params) =>
          Effect.sync(() => {
            calls.push({ method, params })
          }),
        close: Effect.flatMap(Ref.set(closed, true), () =>
          Effect.ignore(Queue.shutdown(updates))
        )
      }
      const fake: FakeConnection = {
        calls,
        updates,
        closed,
        push,
        close: connection.close
      }
      connections.push(fake)
      const scope = yield* Scope.Scope
      yield* Scope.addFinalizer(scope, connection.close)
      return connection
    })
  return { connector, connections }
}

const defaultConfigOptions = [
  {
    id: "devin_version",
    name: "Devin",
    type: "select",
    currentValue: "devin-2-5",
    options: [
      { value: "devin-2-5", name: "Devin 2.5" },
      { value: "devin-swe21-high", name: "SWE-2.1 High" }
    ]
  },
  {
    id: "org_id",
    name: "Organization",
    type: "select",
    currentValue: "org-1",
    options: [{ value: "org-1", name: "org" }]
  },
  {
    id: "repos",
    name: "Repository",
    type: "select",
    currentValue: "",
    options: [{ value: "acme/repo", name: "acme/repo" }]
  }
]

const defaultHandler =
  (overrides: Partial<Record<string, unknown>> = {}): FakeHandler =>
  (context) => {
    const { method } = context
    if (method in overrides) {
      const override = overrides[method]
      return typeof override === "function"
        ? (override as (c: typeof context) => unknown)(context)
        : override
    }
    switch (method) {
      case "initialize":
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { close: {}, resume: {} }
          }
        }
      case "session/new":
        return {
          sessionId: "devin-fake-1",
          configOptions: defaultConfigOptions
        }
      case "session/set_config_option":
        return { configOptions: defaultConfigOptions }
      case "session/prompt":
        return { stopReason: "end_turn" }
      case "session/load":
      case "session/resume":
      case "session/close":
        return {}
      default:
        return {}
    }
  }

const update = (
  sessionId: string,
  update: Record<string, unknown>
): DevinAcpNotification => ({
  method: "session/update",
  params: { sessionId, update }
})

const agentChunk = (sessionId: string, eventId: string, text: string) =>
  update(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
    _meta: {
      "cognition.ai/eventId": eventId,
      "cognition.ai/timestamp": "2026-01-01T00:00:00.000Z"
    }
  })

const eventually = <A, E, R>(
  tries: number,
  run: () => Effect.Effect<A, E, R>,
  check: (a: A) => boolean
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    let result = yield* run()
    for (let i = 0; i < tries && !check(result); i++) {
      yield* Effect.sleep("20 millis")
      result = yield* run()
    }
    return result
  })

const withWorker = <A, E, R>(
  handler: FakeHandler,
  run: (input: {
    readonly worker: WorkerAgent["Service"]
    readonly fakes: ReadonlyArray<FakeConnection>
  }) => Effect.Effect<A, E, R>,
  config?: Parameters<typeof devinAcpWorkerAgentWithConnector>[0]
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = makeFakeConnector(handler)
      const worker = yield* devinAcpWorkerAgentWithConnector(
        config ?? {},
        fake.connector
      )
      return yield* run({ worker, fakes: fake.connections })
    })
  )

const assignment = {
  assignmentId: "assignment-1",
  ticketId: "ticket-1",
  title: "Investigate",
  mandateScope: "Investigate the issue",
  inputs: [{ id: "input-1", kind: "text" as const, text: "Please investigate" }]
}

describe("DevinAcpWorkerAgent", () => {
  it.live("starts a session, configures the model, and prompts", () =>
    withWorker(defaultHandler(), ({ worker, fakes }) =>
      Effect.gen(function* () {
        const started = yield* worker.start(assignment)
        assert.strictEqual(started.binding.type, "devin-acp")
        assert.strictEqual(started.binding.id, "devin-fake-1")

        const calls = yield* eventually(
          50,
          () => Effect.sync(() => [...fakes[0]!.calls]),
          (recorded) =>
            recorded.some((call) => call.method === "session/prompt")
        )
        assert.deepStrictEqual(
          calls.map((call) => call.method),
          [
            "initialize",
            "session/new",
            "session/set_config_option",
            "session/prompt"
          ]
        )
        const setOption = calls[2]!.params as {
          configId: string
          value: string
        }
        assert.strictEqual(setOption.configId, "devin_version")
        assert.strictEqual(setOption.value, "devin-swe21-high")

        const prompt = calls[3]!.params as {
          sessionId: string
          prompt: Array<{ text: string }>
        }
        assert.strictEqual(prompt.sessionId, "devin-fake-1")
        assert.match(prompt.prompt[0]!.text, /Investigate the issue/)
        assert.isFalse(/<worker-report>/.test(prompt.prompt[0]!.text))
      })
    )
  )

  it.live("maps CLI model aliases onto devin_version values", () =>
    withWorker(defaultHandler(), ({ worker, fakes }) =>
      Effect.gen(function* () {
        yield* worker.start({
          ...assignment,
          options: { model: "swe-2-1-high" }
        })
        const setOption = fakes[0]!.calls[2]!.params as { value: string }
        assert.strictEqual(setOption.value, "devin-swe21-high")
      })
    )
  )

  it.live("aggregates stream chunks into pi-style turn messages", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>()
      yield* withWorker(
        defaultHandler({
          "session/prompt": Deferred.await(gate).pipe(
            Effect.as({ stopReason: "end_turn" })
          )
        }),
        ({ worker, fakes }) =>
          Effect.gen(function* () {
            const started = yield* worker.start(assignment)
            const fake = fakes[0]!
            yield* eventually(
              50,
              () =>
                Effect.sync(() =>
                  fake.calls.some((call) => call.method === "session/prompt")
                ),
              Boolean
            )

            fake.push(agentChunk("devin-fake-1", "event-1", "working "))
            fake.push(agentChunk("devin-fake-1", "event-2", "still working"))

            yield* eventually(
              50,
              () => worker.observe(started.binding),
              (observation) => observation.cursor === "event-2"
            )
            const before = yield* worker.observe(started.binding)
            assert.strictEqual(before.status, "running")
            assert.strictEqual(before.messages[0]!.source, "user")
            assert.match(before.messages[0]!.text, /Investigate the issue/)
            assert.isUndefined(before.report)

            yield* Deferred.succeed(gate, undefined)
            const finished = yield* eventually(
              50,
              () => worker.observe(started.binding, before.cursor),
              (observation) =>
                observation.messages.some(
                  (message) => message.source === "worker"
                )
            )
            const workerMessages = finished.messages.filter(
              (message) => message.source === "worker"
            )
            assert.strictEqual(workerMessages.length, 1)
            assert.strictEqual(workerMessages[0]!.text, "working still working")
            assert.strictEqual(finished.status, "finished")
            assert.strictEqual(
              finished.report?.summary,
              "working still working"
            )
            assert.strictEqual(finished.cursor, workerMessages[0]!.eventId)

            const after = yield* worker.observe(
              started.binding,
              finished.cursor
            )
            assert.deepStrictEqual(after.messages, [])
          })
      )
    })
  )

  it.live("derives completion from the native prompt stop reason", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>()
      yield* withWorker(
        defaultHandler({
          "session/prompt": Deferred.await(gate).pipe(
            Effect.as({ stopReason: "end_turn" })
          )
        }),
        ({ worker, fakes }) =>
          Effect.gen(function* () {
            const started = yield* worker.start(assignment)
            fakes[0]!.push(agentChunk("devin-fake-1", "event-1", "all done"))
            const running = yield* eventually(
              50,
              () => worker.observe(started.binding),
              (observation) => observation.messages.length >= 1
            )
            assert.strictEqual(running.status, "running")

            yield* Deferred.succeed(gate, undefined)
            const finished = yield* eventually(
              50,
              () => worker.observe(started.binding),
              (observation) => observation.status === "finished"
            )
            assert.strictEqual(finished.status, "finished")
            assert.strictEqual(finished.report?.state, "ready")
            assert.strictEqual(finished.report?.summary, "all done")
          })
      )
    })
  )

  it.live("sends follow-up inputs as prompts", () =>
    withWorker(defaultHandler(), ({ worker, fakes }) =>
      Effect.gen(function* () {
        const started = yield* worker.start(assignment)
        const fake = fakes[0]!
        yield* worker.send(started.binding, {
          id: "input-2",
          kind: "note",
          text: "Additional context"
        })
        yield* eventually(
          50,
          () =>
            Effect.sync(() =>
              fake.calls.filter((call) => call.method === "session/prompt")
            ),
          (prompts) => prompts.length >= 2
        )
        const prompts = fake.calls.filter(
          (call) => call.method === "session/prompt"
        )
        const params = prompts[1]!.params as {
          prompt: Array<{ text: string }>
        }
        assert.match(params.prompt[0]!.text, /Additional context/)
        assert.match(params.prompt[0]!.text, /id=input-2/)
      })
    )
  )

  it.live("reports a failed turn when the prompt request errors", () =>
    withWorker(
      defaultHandler({
        "session/prompt": new DevinAcpError({
          operation: "session/prompt",
          message: "boom"
        })
      }),
      ({ worker }) =>
        Effect.gen(function* () {
          const started = yield* worker.start(assignment)
          const observation = yield* eventually(
            50,
            () => worker.observe(started.binding),
            (o) => o.status !== "running"
          )
          assert.strictEqual(observation.status, "failed")
        })
    )
  )

  it.live("shows running while a prompt is in flight", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>()
      yield* withWorker(
        defaultHandler({
          "session/prompt": Deferred.await(gate).pipe(
            Effect.as({ stopReason: "end_turn" })
          )
        }),
        ({ worker }) =>
          Effect.gen(function* () {
            const started = yield* worker.start(assignment)
            const running = yield* eventually(
              50,
              () => worker.observe(started.binding),
              (o) => o.status === "running"
            )
            assert.strictEqual(running.status, "running")
            yield* Deferred.succeed(gate, undefined)
            yield* Effect.sleep("100 millis")
            const settled = yield* worker.observe(started.binding)
            assert.strictEqual(settled.status, "finished")
            assert.isUndefined(settled.report)
          })
      )
    })
  )

  it.live("terminates via session/close and detaches the session", () =>
    withWorker(defaultHandler(), ({ worker, fakes }) =>
      Effect.gen(function* () {
        const started = yield* worker.start(assignment)
        const fake = fakes[0]!
        yield* worker.terminate(started.binding)
        const methods = fake.calls.map((call) => call.method)
        assert.ok(methods.includes("session/close"))
        assert.isTrue(yield* Ref.get(fake.closed))
      })
    )
  )

  it.live(
    "re-attaches to unknown bindings with session/load and replays history",
    () =>
      withWorker(
        defaultHandler({
          "session/load": (context: {
            push: (n: DevinAcpNotification) => boolean
          }) => {
            context.push(agentChunk("devin-old", "event-old-1", "history"))
            return {}
          }
        } as never),
        ({ worker, fakes }) =>
          Effect.gen(function* () {
            const observation = yield* eventually(
              50,
              () => worker.observe({ type: "devin-acp", id: "devin-old" }),
              (o) => o.cursor === "event-old-1"
            )
            const fake = fakes[0]!
            const methods = fake.calls.map((call) => call.method)
            assert.deepStrictEqual(methods.slice(0, 2), [
              "initialize",
              "session/load"
            ])
            assert.deepStrictEqual(observation.messages, [])
            assert.strictEqual(observation.cursor, "event-old-1")
          })
      )
  )

  it("normalizes CLI model aliases", () => {
    assert.strictEqual(normalizeAcpModel("swe-2-1-high"), "devin-swe21-high")
    assert.strictEqual(
      normalizeAcpModel("swe-2-1-lightning-max"),
      "devin-swe21-lightning-max"
    )
    assert.strictEqual(normalizeAcpModel("devin-2-5"), "devin-2-5")
  })

  it.live("fails start when the model is not an advertised option", () =>
    withWorker(defaultHandler(), ({ worker }) =>
      Effect.gen(function* () {
        const error = yield* worker
          .start({ ...assignment, options: { model: "nope" } })
          .pipe(Effect.flip)
        assert.strictEqual(error._tag, "WorkerAgentError")
        assert.match(error.message, /not one of the advertised/)
      })
    )
  )

  it.live("reattaches to a dead session on the next call", () =>
    Effect.gen(function* () {
      const fake = makeFakeConnector(
        defaultHandler({
          "session/load": (context: {
            push: (n: DevinAcpNotification) => boolean
          }) => {
            context.push(agentChunk("devin-fake-1", "event-re-1", "resumed"))
            return {}
          }
        })
      )
      const worker = yield* devinAcpWorkerAgentWithConnector({}, fake.connector)
      const started = yield* worker.start(assignment)

      yield* fake.connections[0]!.close

      const observation = yield* eventually(
        50,
        () => worker.observe(started.binding),
        (o) => fake.connections.length >= 2 && o.cursor === "event-re-1"
      )
      assert.strictEqual(fake.connections.length, 2)
      assert.deepStrictEqual(
        fake.connections[1]!.calls.map((call) => call.method).slice(0, 2),
        ["initialize", "session/load"]
      )
      assert.deepStrictEqual(observation.messages, [])
      assert.strictEqual(observation.cursor, "event-re-1")
    }).pipe(Effect.scoped)
  )
})
