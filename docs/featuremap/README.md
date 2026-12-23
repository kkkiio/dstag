# DS Chat verification map

Use these recipes to check what people can see and do in a disposable workspace. Read the [control-dstag guide](../../e2e/control/README.md) for setup and troubleshooting.

## Baseline

Use Node.js 24+, pnpm, MoonBit and Docker. Run from the repository root. Install dependencies and Chromium once, and rebuild after Web changes.

```sh
pnpm install --frozen-lockfile
pnpm --dir e2e exec playwright install chromium
pnpm --dir web build
export PATH="$PWD/e2e/control:$PATH"
control-dstag launch --json
control-dstag doctor --json
control-dstag browser snapshot
```

The default run signs Alice into DS Chat with an empty #general Channel and a deterministic reviewer. Confirm the run directory, revision, URL, mode and fixture. Use only the instance launched for your verification. For another fixture, replace the launch command with the one in the feature's preconditions.

## Driving conventions

- Start each recipe in a fresh run. For parallel runs, set `DSTAG_CONTROL_RUN` to the exact run directory returned by launch or pass `--run DIR` on subsequent commands.
- Run the commands on each line from left to right. Use `control-dstag browser snapshot` to see the current role and name. Resolve repeated labels with `--exact`, `--post "root text"`, `--thread` or `--region "Search results"`.
- Wait for a positive visible result before checking absence. Use `control-dstag transcript --json` to identify a root message, then `control-dstag transcript --root 1 --json` with the observed ID to read its replies.
- Live Servant recipes require an explicitly selected live run with credentials. They can send prompts to a provider and incur charges. Use synthetic data. Skip them when unavailable.

## Evidence and cleanup

Capture before and after each important action. Use a separate directory per feature ID and entry point. For example, after opening a populated thread run the following commands.

```sh
control-dstag browser snapshot --path .local/proof/thread-open/action.txt
control-dstag browser screenshot --path .local/proof/thread-open/action.png
control-dstag transcript --json
control-dstag stop --purge
```

Record commands, stdout, stderr and exit status. Verify mutations by reloading or reading from a second view. Report failures and skipped paths with the attempted command and missing prerequisite. Distinguish manual checks, deterministic scenarios and live observations. Stop the run when done. Evidence outside the run directory survives cleanup.

## Features

- [Account](dschat/account.md) and [workspace navigation](dschat/workspace-navigation.md)
- [Composer](dschat/composer.md), [conversation timeline and reactions](dschat/conversation-timeline.md), [threads](dschat/threads.md) and [search](dschat/search.md)
- [DS participation](dschat/agent-participation.md), [receipts and typing](dschat/agent-progress.md) and [Tickets](dschat/tickets.md)
- [Channel settings](dschat/channel-settings.md), [Workers](dschat/workers.md), [MCP connections](dschat/mcp-settings.md) and [Wiki](dschat/wiki.md)
- [Channel settings API](dstag/channel-settings-api.md)
- Live runs for [thread follow-up](dschat/thread-followup.md), [web access](dschat/ds-web.md) and [conversation recall](dschat/memory.md)

## Maintaining recipes

Start with a title and a short description. Use these four sections in order.

1. `Sub-features` gives each behavior a short ID.
2. `How to get to it (user POV)` lists the user entry points.
3. `Driving it with control-dstag` gives preconditions, literal commands and observable results.
4. `Gotchas` explains situations that could invalidate the check.
