# dstag AGENTS.md

## Project Structure Guide

### Repo Structure & Important Files

```text
.
├── apps/
│   ├── gateway/                  # External platform webhook gateway app
│   ├── server/                   # Control-plane API + embedded worker scheduler runtime
│   └── dschat/                   # React + Vite chat app
├── packages/
│   ├── control-plane/            # API definitions and control-plane domain logic
│   ├── devin-acp-worker/         # Devin ACP worker integration package
│   ├── dschat-source/            # dschat source and workspace projection package
│   ├── messaging/                # Messaging platform adapter logic
│   ├── rawlogs-memory/           # SessionLogs memory design notes
│   ├── router-agent/             # Router/evaluator agent runtime
│   └── worker-scheduler/         # Worker assignment scheduler domain logic
├── migrations/                   # PostgreSQL schema files
├── e2e/                          # Database-backed end-to-end tests
├── deploy/
│   └── helm/dstag/              # Kubernetes/Helm deployment configuration
├── docs/
│   ├── research/                # Research notes and design exploration
│   └── featuremap/              # User-facing feature verification map for the dschat MVP
├── package.json                  # Workspace scripts and shared dev dependencies
├── pnpm-workspace.yaml           # pnpm workspace definition
├── tsconfig.base.json            # Shared TypeScript compiler options
├── tsconfig.test.json            # Type-checking for tests
└── vitest.config.ts              # Vitest discovery configuration
```

Use `apps/` for deployable processes and `packages/` for libraries imported by those processes. Treat `apps/server` as the runtime owner of scheduling; do not create a separate scheduler deployment unless the architecture decision changes.

## Domain Language

- **Channel** — An isolated configuration boundary with its own model settings, prompts, tools, and source configurations.
- **Source** — A configured external event-stream instance that can translate platform events into Triggers.
- **Thread** — A source-native, time-ordered consistency boundary grouping related Triggers.
- **Trigger** — An immutable raw event produced by a Source; _Avoid_: message, delivery.
- **Input** — A typed piece of context delivered to a Ticket.
- **Eval** — A judgment process over a batch of Triggers on a Thread.
- **Decision** — The recorded outcome of an Eval.
- **Mandate** — The immutable authorization under which a Ticket may be executed.
- **Ticket** — A unit of authorized work whose state is independent of any particular agent session.
- **Assignment** — One binding of a Ticket to a worker AgentSession or execution attempt.
- **Subscription** — A many-to-many routing relation between Tickets and Threads.
- **AgentSession** — A concrete agent run session binding one continuous context/journal, with a lifecycle that can start, resume, and end. Crash recovery resumes the same AgentSession; a deliberate ContextReset creates a new one.
- **SessionLogs** — The append-only sequence of memory, summaries, and raw execution records for an AgentSession.
- **FilterPolicy** — A source-scoped deterministic rule that filters or admits incoming Triggers before semantic evaluation.
- **Outbox** — The durable queue for Router-generated replies to external Sources.
- **OutboxMessage** — A queued outbound reply containing content, delivery status, and a snapshot of its concrete target.
- **Gateway** — The service boundary that receives events from external platforms.

## Policies & Mandatory Rules

### No Comments

No implementation comments in the code, write API docs comments only.

Write docs comments with:

- One sentence describing the purpose
- Examples if applicable
- Explanation of parameters and return values
- Edge cases and error conditions

## Operation Guide

```bash
just check
just fmt
just test
just build
```

`just test` builds workspace packages first because package imports resolve through `dist`; this keeps e2e tests from exercising stale control-plane code.
