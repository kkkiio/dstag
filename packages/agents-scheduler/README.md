# Agents Scheduler

Opaque agent scheduler core for ds-tag assignments.

## Usage

```ts
import { AgentsScheduler } from "@ds-tag/agents-scheduler"

const schedulerLayer = AgentsScheduler.layer({
  pollInterval: "10 seconds"
})
```

## Supported Agents

- [x] Devin Cloud through `@ds-tag/agents-devin-acp`
- [ ] Codex Cloud
- [ ] Kubernetes Job Agent
