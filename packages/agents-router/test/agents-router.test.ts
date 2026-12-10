import type { StreamFn } from "@earendil-works/pi-agent-core"
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai"
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createRouterMemoryTools,
  defaultRouterSystemPrompt,
  piRouterAgentLayer,
  productionRouterModel,
  projectRuntimeJournalEntriesToSessionLogs,
  projectRuntimeSessionEvents,
  RouterAgent,
  RouterModelResolver,
  RuntimeAgentFactory,
  RuntimeJournalStore,
  RuntimeSessionFactory,
  type RuntimeSessionEvent
} from "../src/index.js"

const testModel: Model<Api> = {
  id: "test-model",
  name: "Test Model",
  api: "openai-completions",
  provider: "test-provider",
  baseUrl: "https://example.invalid",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false,
  contextWindow: 8192,
  maxTokens: 1024
}

const emptyUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
}

const assistantMessage = (
  model: Model<Api>,
  text: string,
  overrides: Partial<AssistantMessage> = {}
): AssistantMessage => ({
  role: "assistant",
  content: text.length === 0 ? [] : [{ type: "text", text }],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: emptyUsage,
  stopReason: "stop",
  timestamp: Date.now(),
  ...overrides
})

const makeSuccessStreamFn = () => {
  const calls: Array<{
    readonly userText: string | undefined
    readonly messageCount: number
  }> = []
  let count = 0
  const streamFn: StreamFn = (model, context) => {
    const lastMessage = context.messages[context.messages.length - 1]
    calls.push({
      userText:
        lastMessage?.role === "user"
          ? typeof lastMessage.content === "string"
            ? lastMessage.content
            : lastMessage.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("")
          : undefined,
      messageCount: context.messages.length
    })
    count++
    const text = `response-${count}`
    const stream = createAssistantMessageEventStream()
    queueMicrotask(() => {
      const empty = assistantMessage(model, "")
      const final = assistantMessage(model, text)
      stream.push({ type: "start", partial: empty })
      stream.push({ type: "text_start", contentIndex: 0, partial: final })
      stream.push({
        type: "text_delta",
        contentIndex: 0,
        delta: text,
        partial: final
      })
      stream.push({
        type: "text_end",
        contentIndex: 0,
        content: text,
        partial: final
      })
      stream.push({ type: "done", reason: "stop", message: final })
    })
    return stream
  }
  return { streamFn, calls }
}

const makeAbortableStreamFn = (): StreamFn => {
  return (model, _context, options) => {
    const stream = createAssistantMessageEventStream()
    const fail = () => {
      const error = assistantMessage(model, "", {
        stopReason: "aborted",
        errorMessage: "Operation aborted"
      })
      stream.push({ type: "error", reason: "aborted", error })
    }
    if (options?.signal?.aborted === true) {
      queueMicrotask(fail)
    } else {
      options?.signal?.addEventListener("abort", fail, { once: true })
    }
    return stream
  }
}

const runtimeLayer = (rootDirectory: string) =>
  RuntimeSessionFactory.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        RuntimeAgentFactory.layer,
        RuntimeJournalStore.layer(rootDirectory)
      )
    )
  )

const routerTestLayer = (rootDirectory: string, streamFn: StreamFn) => {
  const resolveInputs: Array<{ provider: string; modelId: string }> = []
  const resolverLayer = Layer.succeed(
    RouterModelResolver,
    RouterModelResolver.of({
      resolve: (input) =>
        Effect.sync(() => {
          resolveInputs.push(input)
          return { model: testModel, streamFn }
        })
    })
  )
  const layer = RouterAgent.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(runtimeLayer(rootDirectory), resolverLayer)
    )
  )
  return { layer, resolveInputs }
}

const tempDirectory = () => mkdtempSync(join(tmpdir(), "ds-tag-router-test-"))

describe("RuntimeJournalStore", () => {
  it.effect("creates, appends, and inspects exact untrimmed entries", () =>
    Effect.gen(function* () {
      const root = tempDirectory()
      try {
        yield* Effect.gen(function* () {
          const store = yield* RuntimeJournalStore
          const journal = yield* store.create({ runtimeSessionId: "runtime-1" })
          const longText = "x".repeat(10_000)
          yield* Effect.promise(() =>
            journal.append({
              type: "message",
              message: {
                role: "toolResult",
                toolCallId: "call-1",
                toolName: "read",
                content: [{ type: "text", text: longText }],
                details: { nested: true },
                isError: false,
                timestamp: 123
              }
            })
          )
          yield* Effect.promise(() => journal.close())
          const inspection = yield* store.inspect({
            filePath: journal.filePath,
            expectedRuntimeSessionId: "runtime-1"
          })
          assert.strictEqual(inspection.header.id, "runtime-1")
          assert.strictEqual(inspection.ignoredTrailingBytes, 0)
          assert.strictEqual(inspection.entries.length, 1)
          const entry = inspection.entries[0]
          assert.strictEqual(entry?.type, "message")
          if (
            entry?.type === "message" &&
            entry.message.role === "toolResult"
          ) {
            const content = entry.message.content[0]
            assert.strictEqual(content?.type, "text")
            if (content?.type === "text") {
              assert.strictEqual(content.text.length, 10_000)
              assert.strictEqual(content.text, longText)
            }
            assert.deepStrictEqual(entry.message.details, { nested: true })
          }
          assert.strictEqual(entry?.parentId, null)
          const projected = projectRuntimeJournalEntriesToSessionLogs(
            inspection.entries,
            { toolResultTextMaxChars: 20 }
          )
          assert.strictEqual(projected[0]?.entryType, "message")
          assert.strictEqual(projected[0]?.role, "toolResult")
          assert.strictEqual(projected[0]?.truncated, true)
          assert.strictEqual(projected[0]?.content?.length, 20)
          assert.strictEqual(
            (
              projected[0]?.rawEntry.message as {
                content: Array<{ text: string }>
              }
            ).content[0]?.text.length,
            20
          )
        }).pipe(Effect.provide(RuntimeJournalStore.layer(root)))
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  )

  it.effect(
    "round-trips custom, custom_message, and usage entries exactly",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          yield* Effect.gen(function* () {
            const store = yield* RuntimeJournalStore
            const journal = yield* store.create({
              runtimeSessionId: "runtime-custom"
            })
            yield* Effect.promise(() =>
              journal.append({
                type: "custom",
                customType: "ds-tag.runtime.note",
                data: { note: "worker started" }
              })
            )
            yield* Effect.promise(() =>
              journal.append({
                type: "custom_message",
                customType: "ds-tag.control",
                content: "operator instruction",
                details: { source: "test" },
                display: true
              })
            )
            yield* Effect.promise(() =>
              journal.append({
                type: "usage",
                kind: "llm",
                provider: "test-provider",
                model: "test-model",
                usage: emptyUsage,
                note: "one completion"
              })
            )
            yield* Effect.promise(() => journal.close())
            const inspection = yield* store.inspect({
              filePath: journal.filePath,
              expectedRuntimeSessionId: "runtime-custom"
            })
            assert.deepStrictEqual(
              inspection.entries.map((entry) => entry.type),
              ["custom", "custom_message", "usage"]
            )
            assert.strictEqual(
              inspection.entries[1]?.parentId,
              inspection.entries[0]?.id
            )
            assert.strictEqual(
              inspection.entries[2]?.parentId,
              inspection.entries[1]?.id
            )
            assert.strictEqual(inspection.state.messages.length, 1)
            assert.strictEqual(inspection.state.messages[0]?.role, "user")
            const projected = projectRuntimeJournalEntriesToSessionLogs(
              inspection.entries
            )
            assert.deepStrictEqual(
              projected.map((entry) => [entry.entryType, entry.customType]),
              [
                ["custom", "ds-tag.runtime.note"],
                ["custom_message", "ds-tag.control"],
                ["usage", undefined]
              ]
            )
            assert.strictEqual(projected[1]?.content, "operator instruction")
          }).pipe(Effect.provide(RuntimeJournalStore.layer(root)))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect("treats unterminated trailing bytes as uncommitted on open", () =>
    Effect.gen(function* () {
      const root = tempDirectory()
      try {
        yield* Effect.gen(function* () {
          const store = yield* RuntimeJournalStore
          const journal = yield* store.create({ runtimeSessionId: "runtime-1" })
          yield* Effect.promise(() => journal.close())
          appendFileSync(journal.filePath, '{"type":"message"')
          const sizeWithFragment = statSync(journal.filePath).size
          const inspection = yield* store.inspect({
            filePath: journal.filePath
          })
          assert.strictEqual(
            inspection.ignoredTrailingBytes,
            '{"type":"message"'.length
          )
          assert.strictEqual(statSync(journal.filePath).size, sizeWithFragment)
          const opened = yield* store.open({ filePath: journal.filePath })
          yield* Effect.promise(() => opened.close())
          assert.strictEqual(
            statSync(journal.filePath).size,
            sizeWithFragment - '{"type":"message"'.length
          )
        }).pipe(Effect.provide(RuntimeJournalStore.layer(root)))
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  )

  it.effect("rejects malformed complete lines without modifying them", () =>
    Effect.gen(function* () {
      const root = tempDirectory()
      try {
        yield* Effect.gen(function* () {
          const store = yield* RuntimeJournalStore
          const journal = yield* store.create({ runtimeSessionId: "runtime-1" })
          yield* Effect.promise(() => journal.close())
          appendFileSync(journal.filePath, "not-json\n")
          const before = readFileSync(journal.filePath)
          const error = yield* Effect.flip(
            store.inspect({ filePath: journal.filePath })
          )
          assert.strictEqual(error.operation, "inspect")
          assert.match(error.message, /malformed JSON/)
          assert.deepStrictEqual(readFileSync(journal.filePath), before)
        }).pipe(Effect.provide(RuntimeJournalStore.layer(root)))
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  )
})

describe("RuntimeSessionFactory", () => {
  it.effect(
    "persists prompts at finalized message boundaries and serializes concurrent runs",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          const { streamFn, calls } = makeSuccessStreamFn()
          yield* Effect.gen(function* () {
            const factory = yield* RuntimeSessionFactory
            const session = yield* factory.create({
              lifecycle: {
                mode: "fresh",
                runtimeSessionId: "runtime-1",
                memory: { systemPrompt: "Route work." }
              },
              model: { model: testModel, streamFn },
              thinkingLevel: "low"
            })
            const results = yield* Effect.promise(() =>
              Promise.all([session.prompt("first"), session.prompt("second")])
            )
            assert.deepStrictEqual(
              calls.map((call) => call.userText),
              ["first", "second"]
            )
            assert.strictEqual(results[0]?.responseText, "response-1")
            assert.strictEqual(results[1]?.responseText, "response-2")
            assert.ok(
              results[0].events.some((event) => event.type === "message_update")
            )
            const snapshot = yield* factory.inspect({
              filePath: session.journalFilePath,
              expectedRuntimeSessionId: "runtime-1"
            })
            assert.deepStrictEqual(
              snapshot.entries.map((entry) => entry.type),
              [
                "model_change",
                "thinking_level_change",
                "message",
                "message",
                "message",
                "message",
                "message"
              ]
            )
            const messages = snapshot.messages
            assert.strictEqual(messages[0]?.role, "system")
            assert.strictEqual(messages[1]?.role, "user")
            assert.strictEqual(messages[2]?.role, "assistant")
            assert.strictEqual(messages[3]?.role, "user")
            assert.strictEqual(messages[4]?.role, "assistant")
            assert.strictEqual(snapshot.thinkingLevel, "low")
            assert.strictEqual(session.messages().length, 5)
            yield* Effect.promise(() => session.dispose())
          }).pipe(Effect.provide(runtimeLayer(root)))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect("resumes exactly by appending to the same journal", () =>
    Effect.gen(function* () {
      const root = tempDirectory()
      try {
        const { streamFn } = makeSuccessStreamFn()
        yield* Effect.gen(function* () {
          const factory = yield* RuntimeSessionFactory
          const first = yield* factory.create({
            lifecycle: {
              mode: "fresh",
              runtimeSessionId: "runtime-resume",
              memory: { systemPrompt: "Route work." }
            },
            model: { model: testModel, streamFn }
          })
          yield* Effect.promise(() => first.prompt("first"))
          yield* Effect.promise(() => first.dispose())
          const bytesBefore = readFileSync(first.journalFilePath)
          const resumed = yield* factory.create({
            lifecycle: {
              mode: "resume",
              journalFilePath: first.journalFilePath,
              expectedRuntimeSessionId: "runtime-resume"
            },
            model: { model: testModel, streamFn }
          })
          assert.strictEqual(resumed.runtimeSessionId, "runtime-resume")
          assert.strictEqual(resumed.journalFilePath, first.journalFilePath)
          assert.strictEqual(resumed.messages().length, first.messages().length)
          yield* Effect.promise(() => resumed.prompt("second"))
          yield* Effect.promise(() => resumed.dispose())
          const bytesAfter = readFileSync(first.journalFilePath)
          assert.deepStrictEqual(
            bytesAfter.subarray(0, bytesBefore.length),
            bytesBefore
          )
          assert.ok(bytesAfter.length > bytesBefore.length)
        }).pipe(Effect.provide(runtimeLayer(root)))
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  )

  it.effect(
    "continues from a committed user message after crash-style resume",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          const { streamFn } = makeSuccessStreamFn()
          yield* Effect.gen(function* () {
            const factory = yield* RuntimeSessionFactory
            const store = yield* RuntimeJournalStore
            const first = yield* factory.create({
              lifecycle: {
                mode: "fresh",
                runtimeSessionId: "runtime-crash",
                memory: { systemPrompt: "Route work." }
              },
              model: { model: testModel, streamFn }
            })
            const journalFilePath = first.journalFilePath
            yield* Effect.promise(() => first.dispose())
            const journal = yield* store.open({ filePath: journalFilePath })
            yield* Effect.promise(() =>
              journal.append({
                type: "message",
                message: {
                  role: "user",
                  content: [{ type: "text", text: "unfinished input" }],
                  timestamp: Date.now()
                }
              })
            )
            yield* Effect.promise(() => journal.close())
            const resumed = yield* factory.create({
              lifecycle: { mode: "resume", journalFilePath },
              model: { model: testModel, streamFn }
            })
            const result = yield* Effect.promise(() => resumed.continue())
            assert.strictEqual(result.responseText, "response-1")
            assert.strictEqual(
              resumed.messages().filter((message) => message.role === "user")
                .length,
              1
            )
            yield* Effect.promise(() => resumed.dispose())
          }).pipe(Effect.provide(runtimeLayer(root)))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect("rejects exact resume with the wrong model binding", () =>
    Effect.gen(function* () {
      const root = tempDirectory()
      try {
        const { streamFn } = makeSuccessStreamFn()
        yield* Effect.gen(function* () {
          const factory = yield* RuntimeSessionFactory
          const first = yield* factory.create({
            lifecycle: { mode: "fresh", runtimeSessionId: "runtime-model" },
            model: { model: testModel, streamFn }
          })
          yield* Effect.promise(() => first.dispose())
          const wrongModel = { ...testModel, id: "other-model" }
          const error = yield* Effect.flip(
            factory.create({
              lifecycle: {
                mode: "resume",
                journalFilePath: first.journalFilePath
              },
              model: { model: wrongModel, streamFn }
            })
          )
          assert.strictEqual(error.operation, "journal.resume")
          assert.match(error.message, /test-provider\/test-model/)
        }).pipe(Effect.provide(runtimeLayer(root)))
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  )

  it.effect(
    "abort completes the active run as an aborted assistant message",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          yield* Effect.gen(function* () {
            const factory = yield* RuntimeSessionFactory
            const session = yield* factory.create({
              lifecycle: { mode: "fresh", runtimeSessionId: "runtime-abort" },
              model: { model: testModel, streamFn: makeAbortableStreamFn() }
            })
            const result = yield* Effect.promise(async () => {
              const pending = session.prompt("hold")
              await new Promise((resolve) => setTimeout(resolve, 10))
              session.abort()
              return await pending
            })
            assert.strictEqual(result.errorMessage, "Operation aborted")
            assert.ok(
              result.events.some(
                (event) => event.type === "agent_end" && event.aborted === true
              )
            )
            yield* Effect.promise(() => session.dispose())
          }).pipe(Effect.provide(runtimeLayer(root)))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )
})

describe("RouterModelResolver", () => {
  it.effect("resolves deepseek-flash without contacting the provider", () =>
    Effect.gen(function* () {
      const resolver = yield* RouterModelResolver
      const binding = yield* resolver.resolve(productionRouterModel)
      assert.strictEqual(binding.model.provider, "deepseek")
      assert.strictEqual(binding.model.id, "deepseek-flash")
      assert.strictEqual(binding.model.api, "openai-completions")
      assert.strictEqual(binding.model.reasoning, true)
    }).pipe(Effect.provide(RouterModelResolver.layer))
  )

  it.effect("rejects models outside the registered catalog", () =>
    Effect.gen(function* () {
      const resolver = yield* RouterModelResolver
      const error = yield* Effect.flip(
        resolver.resolve({ provider: "unknown", modelId: "missing" })
      )
      assert.strictEqual(error.operation, "resolve")
      assert.match(error.message, /unknown\/missing/)
    }).pipe(Effect.provide(RouterModelResolver.layer))
  )
})

describe("RouterAgent", () => {
  it.effect(
    "starts with separate logical and runtime identities and renders escaped batches",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          const { streamFn, calls } = makeSuccessStreamFn()
          const fake = routerTestLayer(root, streamFn)
          yield* Effect.gen(function* () {
            const router = yield* RouterAgent
            const binding = yield* router.start({
              routerSessionId: "router-1",
              channelId: "channel-1",
              runtimeSessionId: "runtime-1"
            })
            assert.strictEqual(binding.id, "router-1")
            assert.strictEqual(binding.runtimeSessionId, "runtime-1")
            assert.notStrictEqual(binding.id, binding.runtimeSessionId)
            assert.deepStrictEqual(fake.resolveInputs, [productionRouterModel])
            const result = yield* router.prompt(binding, {
              inputs: [
                {
                  id: "trigger-1",
                  kind: "trigger",
                  threadId: "thread-1",
                  text: "Review <this> & decide"
                }
              ],
              instruction: "Choose"
            })
            assert.strictEqual(result.responseText, "response-1")
            assert.match(
              calls[0]?.userText ?? "",
              /Review &lt;this&gt; &amp; decide/
            )
            assert.match(calls[0]?.userText ?? "", /threadId="thread-1"/)
            assert.match(calls[0]?.userText ?? "", /<router-instruction>/)
            yield* router.stop(binding)
          }).pipe(Effect.provide(fake.layer))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect(
    "uses the default router system prompt in the fresh runtime journal",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          const { streamFn } = makeSuccessStreamFn()
          const fake = routerTestLayer(root, streamFn)
          yield* Effect.gen(function* () {
            const router = yield* RouterAgent
            const factory = yield* RuntimeSessionFactory
            const binding = yield* router.start({
              routerSessionId: "router-1",
              channelId: "channel-1",
              runtimeSessionId: "runtime-1"
            })
            const snapshot = yield* factory.inspect({
              filePath: binding.journalFilePath
            })
            const system = snapshot.messages[0]
            assert.strictEqual(system?.role, "system")
            if (system?.role === "system") {
              assert.strictEqual(system.content, defaultRouterSystemPrompt)
            }
            yield* router.stop(binding)
          }).pipe(Effect.provide(fake.layer))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect(
    "composes the production layer without provider calls during session creation",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          yield* Effect.gen(function* () {
            const router = yield* RouterAgent
            const binding = yield* router.start({
              routerSessionId: "router-production",
              channelId: "channel-1",
              runtimeSessionId: "runtime-production"
            })
            assert.strictEqual(binding.modelProvider, "deepseek")
            assert.strictEqual(binding.modelId, "deepseek-flash")
            yield* router.stop(binding)
          }).pipe(Effect.provide(piRouterAgentLayer(root)))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect(
    "resetContext creates a fresh runtime while leaving the old journal intact",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          const { streamFn } = makeSuccessStreamFn()
          const fake = routerTestLayer(root, streamFn)
          yield* Effect.gen(function* () {
            const router = yield* RouterAgent
            const factory = yield* RuntimeSessionFactory
            const firstBinding = yield* router.start({
              routerSessionId: "router-1",
              channelId: "channel-1",
              runtimeSessionId: "runtime-old"
            })
            yield* router.prompt(firstBinding, {
              inputs: [
                { id: "trigger-1", kind: "trigger", text: "old context" }
              ]
            })
            const oldBytes = readFileSync(firstBinding.journalFilePath)
            const resetBinding = yield* router.resetContext(firstBinding, {
              runtimeSessionId: "runtime-new",
              memory: { systemPrompt: "summary memory" }
            })
            assert.strictEqual(resetBinding.id, firstBinding.id)
            assert.strictEqual(resetBinding.runtimeSessionId, "runtime-new")
            assert.notStrictEqual(
              resetBinding.journalFilePath,
              firstBinding.journalFilePath
            )
            assert.deepStrictEqual(
              readFileSync(firstBinding.journalFilePath),
              oldBytes
            )
            const newSnapshot = yield* factory.inspect({
              filePath: resetBinding.journalFilePath
            })
            assert.strictEqual(newSnapshot.messages.length, 1)
            assert.strictEqual(newSnapshot.messages[0]?.role, "system")
            const result = yield* router.prompt(resetBinding, {
              inputs: [
                { id: "trigger-2", kind: "trigger", text: "new context" }
              ]
            })
            assert.strictEqual(result.responseText, "response-2")
            yield* router.stop(resetBinding)
          }).pipe(Effect.provide(fake.layer))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect(
    "resumes a logical session exactly after stop and reactivation",
    () =>
      Effect.gen(function* () {
        const root = tempDirectory()
        try {
          const { streamFn } = makeSuccessStreamFn()
          const fake = routerTestLayer(root, streamFn)
          yield* Effect.gen(function* () {
            const router = yield* RouterAgent
            const started = yield* router.start({
              routerSessionId: "router-1",
              channelId: "channel-1",
              runtimeSessionId: "runtime-exact"
            })
            yield* router.prompt(started, {
              inputs: [
                { id: "trigger-1", kind: "trigger", text: "before stop" }
              ]
            })
            const bytesBefore = readFileSync(started.journalFilePath)
            yield* router.stop(started)
            const resumed = yield* router.resume({
              routerSessionId: "router-1",
              channelId: "channel-1",
              journalFilePath: started.journalFilePath,
              expectedRuntimeSessionId: "runtime-exact"
            })
            assert.strictEqual(resumed.runtimeSessionId, "runtime-exact")
            assert.strictEqual(resumed.journalFilePath, started.journalFilePath)
            assert.deepStrictEqual(fake.resolveInputs.at(-1), {
              provider: testModel.provider,
              modelId: testModel.id
            })
            yield* router.prompt(resumed, {
              inputs: [
                { id: "trigger-2", kind: "trigger", text: "after resume" }
              ]
            })
            const bytesAfter = readFileSync(started.journalFilePath)
            assert.deepStrictEqual(
              bytesAfter.subarray(0, bytesBefore.length),
              bytesBefore
            )
            yield* router.stop(resumed)
          }).pipe(Effect.provide(fake.layer))
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
  )

  it.effect("exposes live runtime events as a stream", () =>
    Effect.gen(function* () {
      const root = tempDirectory()
      try {
        const { streamFn } = makeSuccessStreamFn()
        const fake = routerTestLayer(root, streamFn)
        yield* Effect.gen(function* () {
          const router = yield* RouterAgent
          const binding = yield* router.start({
            routerSessionId: "router-1",
            channelId: "channel-1"
          })
          const fiber = yield* Stream.runCollect(
            router.events(binding).pipe(Stream.take(1))
          ).pipe(Effect.forkChild)
          yield* Effect.promise(
            () => new Promise((resolve) => setTimeout(resolve, 10))
          )
          yield* router.prompt(binding, {
            inputs: [{ id: "trigger-1", kind: "trigger", text: "hello" }]
          })
          const collected = yield* Fiber.join(fiber)
          assert.strictEqual(Array.from(collected)[0]?.type, "agent_start")
          yield* router.stop(binding)
        }).pipe(Effect.provide(fake.layer))
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  )
})

describe("SessionLogs projection", () => {
  it("trims tool result text only in projected records", () => {
    const longText = "x".repeat(100)
    const message = {
      role: "toolResult" as const,
      toolCallId: "call-1",
      toolName: "read",
      content: [
        { type: "text" as const, text: longText },
        {
          type: "image" as const,
          data: "aaaa",
          mimeType: "image/png"
        }
      ],
      isError: false,
      timestamp: 1
    }
    const event: RuntimeSessionEvent = {
      type: "message_end",
      raw: { type: "message_end", message },
      messageRole: "toolResult",
      toolCallId: "call-1",
      toolName: "read"
    }
    const records = projectRuntimeSessionEvents(
      [event],
      { toolResultTextMaxChars: 10 },
      1
    )
    assert.strictEqual(records.length, 1)
    const record = records[0]
    assert.strictEqual(record?.sequence, 1)
    assert.strictEqual(record?.entryType, "custom")
    assert.strictEqual(record?.customType, "ds-tag.runtime.message_end")
    assert.strictEqual(record?.role, "toolResult")
    assert.strictEqual(record?.truncated, true)
    assert.strictEqual(record?.content, "x".repeat(10))
    const data = record?.rawEntry.data as {
      toolContent: Array<{
        type: string
        text?: string
        truncated?: boolean
        omitted?: true
      }>
    }
    assert.strictEqual(data.toolContent[0]?.text, "x".repeat(10))
    assert.strictEqual(data.toolContent[0]?.truncated, true)
    assert.deepStrictEqual(data.toolContent[1], {
      type: "image",
      omitted: true
    })
    const original = message.content[0]
    assert.strictEqual(original.type, "text")
    if (original.type === "text") {
      assert.strictEqual(original.text.length, 100)
    }
  })
})

describe("Router memory tools", () => {
  it("exposes only the three fixed explicit memory operations", async () => {
    const calls: Array<readonly [string, unknown]> = []
    const tools = createRouterMemoryTools({
      listSessions: async (input) => {
        calls.push(["list_sessions", input])
        return { sessions: [], nextCursor: null }
      },
      searchLogs: async (input) => {
        calls.push(["search_logs", input])
        return { entries: [], hasMore: false }
      },
      readLogs: async (input) => {
        calls.push(["read_logs", input])
        return { entries: [], hasMore: false }
      }
    })

    assert.deepStrictEqual(
      tools.map((tool) => tool.name),
      ["list_sessions", "search_logs", "read_logs"]
    )
    await tools[0]!.execute(
      "call-1",
      { role: "router", limit: 2 },
      undefined,
      undefined
    )
    await tools[1]!.execute(
      "call-2",
      { query: "alpha", sessionId: "1" },
      undefined,
      undefined
    )
    const read = await tools[2]!.execute(
      "call-3",
      { sessionId: "1", sequenceFrom: 2 },
      undefined,
      undefined
    )
    assert.deepStrictEqual(calls, [
      ["list_sessions", { role: "router", limit: 2 }],
      ["search_logs", { query: "alpha", sessionId: "1" }],
      ["read_logs", { sessionId: "1", sequenceFrom: 2 }]
    ])
    assert.deepStrictEqual(read.structuredContent, {
      entries: [],
      hasMore: false
    })
    assert.strictEqual(read.content[0]?.type, "text")
  })
})
