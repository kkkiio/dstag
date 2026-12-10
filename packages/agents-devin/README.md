# Devin Cloud Agents

Devin Cloud worker adapter for ds-tag. 

It uses the Devin REST v3 API as the authoritative control plane for creating sessions, delivering inputs, polling status, reading messages, and terminating sessions. 

## Usage

```ts
import { devinWorkerAgentLayer } from "@ds-tag/agents-devin"

const workerAgentLayer = devinWorkerAgentLayer({
  apiKey: process.env.DEVIN_API_KEY!,
  orgId: process.env.DEVIN_ORG_ID!
})
```

`workerAgentLayer` provides the scheduler `WorkerAgent` service. For lower-level access, provide `DevinCloud.layer` and use the `DevinCloud` service directly.