# @dstag/router-agent

Router Agent implementation built on `@earendil-works/pi-agent-core`.

## Supported Models

- [x] deepseek/deepseek-flash

## Tools

The router agent provides the following tools:

- Ticket Management: create, update, close, and list tickets for work that needs to be done.
- WebSearch/WebFetch: search and fetch web pages for information.
- Download: download files from external sources.
- Codemode: lightweight sandbox for tool composition and execution.

The toolset is extensible, so sources can provide additional tools.
For example, the dschat source can provide `send_message` tool to send messages including images and files.

TODO: investigate existing plugin/extension ecosystem for tools, e.g. pi coding agent's plugin system

## Session journals

The journal format mimic pi-coding-agent's session jsonl format.

## Example

```ts
import { piRouterAgentLayer, RouterAgent } from "@dstag/router-agent"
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
