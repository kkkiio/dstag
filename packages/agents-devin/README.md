# Devin Cloud Agents

Devin Cloud worker adapters for ds-tag.

## REST adapter (`DevinCloud`, `DevinWorkerAgent`)

Uses the Devin REST v3 API as the authoritative control plane for creating sessions, delivering inputs, polling status, reading messages, and terminating sessions. It relies on `structured_output` for status reporting, which requires paid sessions — the v3 `devin_mode` enum cannot start free SWE-2.1 sessions.

```ts
import { devinWorkerAgentLayer } from "@ds-tag/agents-devin"

const workerAgentLayer = devinWorkerAgentLayer({
  apiKey: process.env.DEVIN_API_KEY!,
  orgId: process.env.DEVIN_ORG_ID!
})
```

`workerAgentLayer` provides the scheduler `WorkerAgent` service. For lower-level access, provide `DevinCloud.layer` and use the `DevinCloud` service directly.

## ACP adapter (`DevinAcpWorkerAgent`)

Drives Devin Cloud through `devin acp --cloud` (the CLI's ACP stdio proxy, authenticated via `devin auth login`). This is the way to use **free SWE-2.1 models**, which are a _model selection_ over ACP rather than a `devin_mode`.

```ts
import { devinAcpWorkerAgentNodeLayer } from "@ds-tag/agents-devin"

const workerAgentLayer = devinAcpWorkerAgentNodeLayer({
  model: "swe-2-1-high" // CLI alias; ACP value is devin-swe21-high (default)
})
```

Each session spawns one `devin acp --cloud` child process speaking newline-delimited JSON-RPC: `initialize` → `session/new` → `session/set_config_option` (`devin_version`, `org_id`, `repos`, `persona_slug`, `platform`) → `session/prompt`. Cloud session ids (`devin-<hex>`) double as the worker binding id, so the REST adapter can still inspect the same session.

Status reporting uses a `<worker-report>{...}</worker-report>` JSON block convention in the agent's message stream, since free sessions do not support `structured_output`. Messages carry durable `cognition.ai/eventId` event ids and the observation cursor is the last delivered event id; after a restart the adapter re-attaches via `session/load` (falling back to `session/resume`), which replays history with the same event ids.

### Limitations

- Requires the `devin` CLI on `PATH`, authenticated for cloud use; no PAT/service-token path.
- `terminate` is best-effort: `session/close` (then `session/cancel`) plus killing the relay process. The cloud session may remain idle server-side; archive via the REST adapter or `app.devin.ai` if needed.
- Event buffer is capped (2000) and the cursor is not comparable across a re-attach if the agent omits `eventId` metadata.
- `session/request_permission` auto-selects the first `allow*` option; other agent-to-client requests get `-32601`.

`devinAcpWorkerAgentWithConnector(config, connector)` exposes the transport seam (`DevinAcpConnector`) for tests or a future direct-WebSocket connector. A gated smoke test exists at `test/devin-acp.live.test.ts` (`DS_TAG_DEVIN_ACP_LIVE=1`).
