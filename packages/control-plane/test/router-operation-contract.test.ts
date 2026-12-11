import { describe, expect, it } from "vitest"
import { DecisionKind, routerOperationInstruction } from "../src/index.js"

describe("router operation contract", () => {
  it("documents operation-recorded decisions and fallback behavior", () => {
    expect(routerOperationInstruction).toMatchInlineSnapshot(`
      "Evaluate the supplied trigger batch for one thread.
      Record every routing outcome through the control-plane operations available to you while this run is active; your final response text is only a report and is never authoritative.
      Use an accept decision when delegated ticket work should be created, attach when the batch belongs to an existing open ticket, ignore when no action is needed, stop when an existing ticket should end, and unavailable when the batch cannot be judged.
      If the run ends without recording a decision, the control plane records a fallback unavailable decision."
    `)
  })

  it("keeps the decision kinds needed by the operation lifecycle", () => {
    expect(DecisionKind.literals).toEqual([
      "accept",
      "attach",
      "reopen",
      "stop",
      "ignore",
      "unavailable"
    ])
  })
})
