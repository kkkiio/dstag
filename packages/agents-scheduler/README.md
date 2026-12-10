# Agents Scheduler

Effect-native scheduler core for ds-tag assignments. It synchronizes local Assignment state with opaque external worker agents, using the prototype separation between Tickets, Assignments, and worker sessions.

## Installation

This is an internal workspace package and is not published separately.

```bash
pnpm install
```

## Usage

```ts
import { AgentsScheduler } from "@ds-tag/agents-scheduler"

const schedulerLayer = AgentsScheduler.layer({
  pollInterval: "10 seconds"
})
```

The layer requires two services:

- `WorkerAgent` — starts workers, delivers inputs, observes worker state, and terminates workers.
- `AssignmentStore` — owns durable Assignment, Input, AgentSession, and SessionLog projections.

## Current boundary

The scheduler core is implemented; the durable SQL `AssignmentStore` projection is not implemented yet. `syncOnce` is the testable unit of orchestration, and `run` repeats it on the configured polling schedule.

The scheduler deliberately does not decide Ticket outcomes. It reports worker observations and failures to `AssignmentStore`; control-plane domain logic owns Ticket state transitions.

## Supported Agents

- [x] Devin Cloud through `@ds-tag/agents-devin`
- [ ] Codex Cloud
- [ ] Kubernetes Job Agent
