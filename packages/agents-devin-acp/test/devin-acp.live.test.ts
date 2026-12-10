import { assert, describe, it } from "@effect/vitest"
import { WorkerAgent, type WorkerObservation } from "@ds-tag/agents-scheduler"
import { Duration, Effect } from "effect"
import { devinAcpWorkerAgentNodeLayer } from "../src/index.js"

const live = process.env.DS_TAG_DEVIN_ACP_LIVE === "1"

describe("DevinAcpWorkerAgent (live devin acp --cloud)", () => {
  it.live.skipIf(!live)(
    "starts a free SWE-2.1 session and streams updates",
    () =>
      Effect.gen(function* () {
        const worker = yield* WorkerAgent
        const started = yield* worker.start({
          assignmentId: "live-assignment",
          ticketId: "live-ticket",
          title: "Smoke test",
          mandateScope: "Reply with exactly: OK",
          inputs: []
        })
        assert.strictEqual(started.binding.type, "devin-acp")
        assert.match(started.binding.id, /^devin-/)

        let observation: WorkerObservation | undefined
        const deadline = Date.now() + Duration.toMillis(Duration.minutes(3))
        while (
          Date.now() < deadline &&
          (observation === undefined ||
            !observation.messages.some(
              (message) => message.source === "worker"
            ))
        ) {
          yield* Effect.sleep("2 seconds")
          observation = yield* worker.observe(
            started.binding,
            observation?.cursor
          )
        }
        assert.isDefined(observation)
        assert.ok(
          observation!.messages.some((message) => message.source === "worker")
        )

        yield* worker.terminate(started.binding)
      }).pipe(
        Effect.provide(devinAcpWorkerAgentNodeLayer({ model: "swe-2-1-high" })),
        Effect.scoped
      )
  )
})
