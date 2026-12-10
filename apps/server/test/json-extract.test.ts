import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { extractJsonObjectText } from "../src/DeepSeekRouterEvaluator.js"

describe("extractJsonObjectText", () => {
  it.effect("returns the normalized object when the text is pure JSON", () =>
    Effect.sync(() => {
      assert.strictEqual(
        extractJsonObjectText(
          ' { "kind": "ignore", "reason": ["no action"] } '
        ),
        '{"kind":"ignore","reason":["no action"]}'
      )
    })
  )

  it.effect("strips markdown code fences and surrounding prose", () =>
    Effect.sync(() => {
      const text =
        'Here is my decision:\n```json\n{"kind":"accept","title":"T","scope":"S","summary":"Sum"}\n```\nDone.'
      assert.strictEqual(
        extractJsonObjectText(text),
        '{"kind":"accept","title":"T","scope":"S","summary":"Sum"}'
      )
    })
  )

  it.effect("skips braces inside JSON string literals", () =>
    Effect.sync(() => {
      const text =
        'prefix {"kind":"ignore","reason":["braces { inside } strings"]} suffix'
      assert.strictEqual(
        extractJsonObjectText(text),
        '{"kind":"ignore","reason":["braces { inside } strings"]}'
      )
    })
  )

  it.effect("skips escaped quotes inside JSON strings", () =>
    Effect.sync(() => {
      const text =
        'noise {"kind":"ignore","reason":["quoted \\"end\\" still inside"]} trailing'
      assert.strictEqual(
        extractJsonObjectText(text),
        '{"kind":"ignore","reason":["quoted \\"end\\" still inside"]}'
      )
    })
  )

  it.effect("returns the first parseable object among candidates", () =>
    Effect.sync(() => {
      const text =
        '{invalid: not json} {"kind":"unavailable"} {"kind":"ignore"}'
      assert.strictEqual(extractJsonObjectText(text), '{"kind":"unavailable"}')
    })
  )

  it.effect(
    "does not treat a top-level JSON array as the decision object",
    () =>
      Effect.sync(() => {
        const text = '["not", "an", "object"]'
        assert.strictEqual(extractJsonObjectText(text), text)
      })
  )

  it.effect("returns the trimmed original text when no JSON exists", () =>
    Effect.sync(() => {
      assert.strictEqual(
        extractJsonObjectText("  plain prose without json  "),
        "plain prose without json"
      )
    })
  )
})
