# Agents Scheduler

Opaque agent scheduler core for dstag assignments.

## Usage

```ts
import { AgentsScheduler } from "@dstag/agents-scheduler"

const schedulerLayer = AgentsScheduler.layer({
  pollInterval: "10 seconds"
})
```

## Supported Agents

- [x] Devin Cloud through `@dstag/agents-devin-acp`
- [ ] Codex Cloud
- [ ] Kubernetes Job Agent
