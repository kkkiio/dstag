# Router context and hosted tools

The Router receives grouped system prompt sections and hosted web tools on DeepSeek flash models.

## Sub-features

- `router-system-prompt` assembles identity, `Routing`, `Delegation`, `Replies`, tool guidelines, `Channel purpose`, and `Channel instructions` as separate system prompt sections.
- `router-channel-purpose` injects the Channel purpose into the Router system prompt instead of each event payload.
- `router-channel-instructions` injects the Channel instruction into the Router system prompt.
- `router-tool-guidelines` includes the codemode guidelines from registered tools.
- `router-hosted-search` exposes `web_search` as a hosted tool.
- `router-hosted-fetch` exposes `web_fetch` as a hosted tool.

## How to get to it (user POV)

- Configure a Channel purpose and Channel prompt in Channel settings.
- Mention `@ds` with a request that needs current web information or a URL to read.
- DS may use hosted web search or web fetch before replying or delegating work.

## Driving it with moon test

Preconditions:

- MoonBit toolchain and server dependencies are installed.
- Run commands from the repository root.

- **Hosted tools and prompt snapshot proof.** Run:
  ```bash
  cd server && moon test --no-parallelize --target native -p KKKIIO/dstag/router_agent -f '*router snapshot*'
  ```
  The YAML snapshot contains `Routing:`, `Delegation:`, `Replies:`, `Guidelines:`, `Channel purpose:`, and `Channel instructions:`, with `codemode` as a function tool and `web_search` / `web_fetch` as hosted tools.
- **Purpose injection proof.** Run:
  ```bash
  cd server && moon test --no-parallelize --target native -p KKKIIO/dstag/router_agent -f '*DS handles Worker outcomes*'
  ```
  The captured Router system prompt contains `Channel purpose:` and the configured Channel purpose.
- **Full native proof.** Run `just native-test`; all server tests must pass.
- **Live proof.** With `DS_ROUTER_API_KEY` configured for a DeepSeek flash model, ask `@ds` to read a URL or answer a current-information question in a Channel with the Router enabled; DS should reply or delegate using the hosted tools.

## Gotchas

- Hosted web search and fetch require a DeepSeek flash model (`deepseek-v4-flash` or `deepseek-flash`); non-flash overrides may reject them.
- Only `codemode` is declared as a model-facing function tool. Orchestrator and MCP tools remain callable inside codemode and do not appear as separate entries in `tools`.
- Channel purpose and Channel instructions are omitted from the system prompt when empty.
- The Server Agent currently has only the `bash` tool and no hosted tools.
- System prompt and tool snapshots are developer-facing; do not expose raw session logs, tool traces, or internal execution metadata to Channel members.
