# Devin ACP Worker

Devin Cloud worker adapter using `devin acp --cloud`. This is the supported worker backend for **free** SWE-2.1 models.

```ts
import { devinAcpWorkerAgentNodeLayer } from "@dstag/devin-acp-worker"

const workerAgentLayer = devinAcpWorkerAgentNodeLayer({
  model: "swe-2-1-high"
})
```

## Credentials

The CLI must be installed and authenticated. Cloud session ids are used as worker binding ids. A gated smoke test is available with `DSTAG_DEVIN_ACP_LIVE=1`.
