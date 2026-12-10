# @ds-tag/agents-router

Router Agent runtime adapter built directly on `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`. It does not depend on `@earendil-works/pi-coding-agent`.

The package intentionally defines module-local DTOs. Control-plane persistence models can later map Tickets, Inputs, Threads, and AgentSessions onto these types without this package depending on that persistence work.

## Concepts

A **logical router session** is the stable router identity owned by `RouterAgent`. It is separate from a **RuntimeSession**, which is one pi-agent-core runtime reconstructed from or appending to one JSONL runtime journal.

This separation makes the lifecycle explicit:

- `RouterAgent.start` creates a fresh logical session and a fresh RuntimeSession journal.
- `RouterAgent.resume` performs exact crash recovery by reopening an existing journal. The journaled transcript, model selection, and thinking level are authoritative.
- `RouterAgent.continue` continues generation when exact recovery finds that the last committed message is a user or tool-result message.
- `RouterAgent.resetContext` deliberately creates a fresh RuntimeSession and journal from caller-supplied memory. The old journal is closed and left intact. ContextReset is not crash recovery.
- `RouterAgent.stop` disposes the active runtime and closes, but never deletes, its journal.

## Model resolution

`RouterModelResolver` uses pi-ai provider catalogs directly. The first supported production model is:

```ts
{
  provider: "deepseek",
  modelId: "deepseek-flash"
}
```

DeepSeek credentials are read by pi-ai from `DEEPSEEK_API_KEY` when a model request is made. Constructing layers, resolving catalog models, and creating sessions do not contact the provider.

## Runtime journals

`RuntimeJournalStore` writes one `<runtimeSessionId>.jsonl` file per RuntimeSession below a caller-selected file-volume directory. The format adapts Pi's SessionEntry concepts:

- a versioned runtime-session header
- chained entries with `id` and `parentId`
- exact finalized `message` entries
- `model_change` and `thinking_level_change` entries

Journal creation writes the header through a same-directory temporary file and atomic rename. Entry appends are complete newline-terminated JSON objects followed by `fsync` before acknowledgment. When a journal is opened for append, an unterminated trailing fragment is treated as an uncommitted crash remnant and truncated; malformed complete lines fail validation. Runtime journal messages, including tool results, are never trimmed.

## Runtime shell

`RuntimeSessionFactory` provides the minimal pi-agent-core shell:

- exact state reconstruction from a runtime journal
- serialized prompts and continuations
- event capture and subscription
- abort and dispose behavior
- journal persistence at finalized `message_end` boundaries

`RuntimeAgentFactory` is a structural seam around pi-agent-core so tests can use a local stream or fake agent without provider credentials.

## SessionLogs projection

`SessionLogs.ts` is a pure projection layer, separate from runtime persistence. It can project live runtime events or exact journal entries into semantic log records. Tool-result text may be truncated only in these projections. Projection never mutates or rewrites the runtime journal.

## Example

```ts
import { piRouterAgentLayer, RouterAgent } from "@ds-tag/agents-router"
import { Effect } from "effect"

const program = Effect.gen(function* () {
  const router = yield* RouterAgent
  const binding = yield* router.start({
    routerSessionId: "agent-session-1",
    channelId: "channel-1"
  })

  const result = yield* router.prompt(binding, {
    inputs: [
      {
        id: "trigger-1",
        kind: "trigger",
        threadId: "thread-1",
        text: "A review was requested"
      }
    ]
  })

  yield* router.stop(binding)
  return result.responseText
}).pipe(Effect.provide(piRouterAgentLayer("/var/lib/ds-tag/router-journals")))
```

Supplying a custom memory bootstrap is optional for fresh sessions. ContextReset always requires an explicit memory bootstrap so the caller controls what continuity survives the reset.

Package tests use local fake streams and do not make real model API calls.
