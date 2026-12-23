# control-dstag

Drive a disposable DS Chat workspace from a shell. Each invocation controls the same browser page until you stop the run. For feature recipes see the [verification map](../../docs/featuremap/README.md).

## Quick start

Use Node 24+, pnpm, MoonBit and a running Docker daemon. From the repository root, install dependencies and Chromium once, then build the Web UI after frontend changes.

```sh
pnpm install --frozen-lockfile
pnpm --dir e2e exec playwright install chromium
pnpm --dir web build
export PATH="$PWD/e2e/control:$PATH"
control-dstag launch --json
control-dstag doctor --json
control-dstag agent prompt --text "check the deployment"
control-dstag browser wait --thread --text "Reviewed the request: check the deployment"
control-dstag browser snapshot --path .local/proof/deployment/thread.txt
control-dstag browser screenshot --path .local/proof/deployment/thread.png
control-dstag transcript --json
control-dstag agent state --json
control-dstag stop --purge
```

## Runs

- Each launch starts PostgreSQL, the API, a web preview and Chromium on local endpoints. Use `--headed` to watch. The default `--mode bdd --fixture reviewer` signs Alice in, creates #general and adds a deterministic reviewer.
- Choose `--fixture general` to start without a worker, `--fixture wiki` for a saved redirect note or `--fixture signin` for the sign-in screen. Use `browser login` to sign in with the run's disposable account.
- `--mode server` starts the ordinary server without a model. `--mode servant` uses a live model with DS_SERVANT_API_KEY or DEEPSEEK_API_KEY and may incur charges. Use synthetic prompts. The reviewer fixture only works in bdd mode.
- Pin parallel runs with `export DSTAG_CONTROL_RUN=/tmp/dstag-control-…` using the exact run returned by launch, or pass `--run DIR`. Otherwise commands target the most recent launch. Send one command at a time per run.
- `doctor` checks API, Web and browser health. The revision identifies the checkout at launch. Rebuild and relaunch after changes. Logs stay under the run directory. `stop` disposes the browser, servers, uploaded files and database. `stop --purge` also removes the run directory, so save evidence elsewhere.

## Actions

See `control-dstag --help`. Use `browser snapshot` to find accessible labels. Scope repeated controls with `--post "exact root text"` or `--thread`. Use `--exact` for whole names, `--timeout` in milliseconds, and `browser count --expect 0` for absence after a positive wait. A failed check exits nonzero. Use `--json` for scripting.

`chat send` posts literal text. `agent prompt` adds @ds and opens the matching thread. Use unique root messages. `transcript` reads the current Channel's latest messages, and `transcript --root ID` reads replies. `api GET` and `api POST` use this browser's credentials on the run's own API. `agent state` is a local diagnostic for Router sessions, activity and memory counts. Use the visible answer to judge recall quality.
