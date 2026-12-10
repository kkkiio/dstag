import { assert, describe, it } from "@effect/vitest"
import { expect } from "vitest"
import { Effect, Schema } from "effect"
import {
  RouterDecision,
  routerDecisionInstruction
} from "../src/domain/RouterControlPlane.js"

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(RouterDecision))

describe("RouterDecision contract", () => {
  it.effect("accepts all three decision kinds", () =>
    Effect.gen(function* () {
      const accept = yield* decode(
        JSON.stringify({
          kind: "accept",
          title: "T",
          scope: "S",
          summary: "Sum",
          reason: ["r"]
        })
      )
      assert.strictEqual(accept.kind, "accept")

      const ignore = yield* decode(
        JSON.stringify({ kind: "ignore", reason: ["r"] })
      )
      assert.strictEqual(ignore.kind, "ignore")

      const unavailable = yield* decode(JSON.stringify({ kind: "unavailable" }))
      assert.strictEqual(unavailable.kind, "unavailable")
    })
  )

  it.effect("rejects reopen, stop, excess properties, and missing fields", () =>
    Effect.gen(function* () {
      const onExcess = Schema.decodeUnknownEffect(
        Schema.fromJsonString(RouterDecision),
        { onExcessProperty: "error" }
      )
      const cases = [
        JSON.stringify({ kind: "reopen" }),
        JSON.stringify({ kind: "stop" }),
        JSON.stringify({ kind: "accept", title: "T", scope: "S" }),
        JSON.stringify({
          kind: "ignore",
          reason: ["r"],
          extra: "not allowed"
        }),
        JSON.stringify(["not an object"]),
        "not json at all"
      ]
      for (const text of cases) {
        const result = yield* onExcess(text).pipe(Effect.result)
        assert.isTrue(
          result._tag === "Failure",
          `expected rejection for: ${text}`
        )
      }
    })
  )

  it("documents the JSON decision contract in the instruction", () => {
    expect(routerDecisionInstruction).toMatchInlineSnapshot(`
      "Evaluate the supplied trigger batch as one thread-scoped routing decision.
      Return exactly one JSON object and no markdown, prose, or surrounding text.
      Valid shapes are:
      {"kind":"ignore","reason":["short reason"]}
      {"kind":"unavailable","reason":["short reason"]}
      {"kind":"accept","title":"short ticket title","scope":"bounded mandate scope","summary":"worker-facing summary","reason":["short reason"]}
      Use accept only when delegated ticket work should be created. Use ignore when no action is needed. Use unavailable when the batch cannot be judged. Do not return reopen or stop in this version."
    `)
  })
})
