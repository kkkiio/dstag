import { describe, expect, it } from "vitest"
import {
  defaultRouterSystemPrompt,
  prototypeRouterSystemPrompt,
  renderRouterPrompt
} from "@dstag/router-agent"

describe("router prototype baseline", () => {
  it("uses the copied prototype system prompt as the default", () => {
    expect(defaultRouterSystemPrompt).toBe(prototypeRouterSystemPrompt)
    for (const section of [
      "## dispatch",
      "## admission",
      "## subscriptions",
      "## replies"
    ]) {
      expect(prototypeRouterSystemPrompt).toContain(section)
    }
    expect(prototypeRouterSystemPrompt).toContain(
      "Route them with orchestrator_route"
    )
    expect(prototypeRouterSystemPrompt).toContain(
      "orchestrator_eval_read reads any of them whole by its id"
    )
  })

  it("passes a pre-rendered candidate card through unchanged", () => {
    const card = JSON.stringify({
      trigger_id: "1",
      strength: "explicit",
      mode: "auto",
      next_action:
        "Route it with orchestrator_route as dispatch says: accept, attach, stop or ignore."
    })
    expect(renderRouterPrompt({ text: card })).toBe(card)
  })
})
