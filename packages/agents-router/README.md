# @dstag/agents-router

Router Agent implementation built on `@earendil-works/pi-agent-core`.

## Model resolution

`RouterModelResolver` uses pi-ai provider catalogs directly. The first supported production model is:

```ts
{
  provider: "deepseek",
  modelId: "deepseek-flash"
}
```

## Session journals

The journal format mimic pi-coding-agent's session jsonl format.

## Example

```ts
import { piRouterAgentLayer, RouterAgent } from "@dstag/agents-router"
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
}).pipe(Effect.provide(piRouterAgentLayer("/var/lib/dstag/router-journals")))
```

Supplying a custom memory bootstrap is optional for fresh sessions. 
