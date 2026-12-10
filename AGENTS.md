# ds-tag AGENTS.md

## Project Structure Guide

### Repo Structure & Important Files

```text
.
├── apps/
│   ├── gateway/                  # External platform webhook gateway app
│   ├── server/                   # Control-plane API + embedded agents scheduler runtime
│   │   ├── src/                  # Effect HTTP server entrypoint
│   │   └── test/                 # Server/backend integration tests
│   └── web/                      # React + Vite browser app
├── packages/
│   ├── agents-devin/             # Devin cloud agent integration package
│   ├── agents-scheduler/         # Scheduler domain logic used by apps/server
│   ├── control-plane/            # API definitions and control-plane domain logic
│   │   └── migrations/           # PostgreSQL schema migrations
│   ├── messaging/                # Messaging platform adapter logic
│   └── source-web/               # Shared web-facing source package
├── deploy/
│   └── helm/ds-tag/              # Kubernetes/Helm deployment configuration
├── docs/research/                # Research notes and design exploration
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
- **AgentSession** — A concrete agent run session binding one continuous context/journal, with a lifecycle that can start, resume, and end. Crash recovery resumes the same AgentSession; a deliberate ContextReset creates a new one. The current Router of a Channel is the active `role='router'` AgentSession for that Channel, not a separate long-lived identity.
- **SessionLogs** — The append-only sequence of memory, summaries, and raw execution records for an AgentSession.
- **FilterPolicy** — A source-scoped deterministic rule that filters or admits incoming Triggers before semantic evaluation.
- **Outbox** — The durable queue for Router-generated replies to external Sources.
- **OutboxMessage** — A queued outbound reply containing content, delivery status, and a snapshot of its concrete target.
- **Gateway** — The service boundary that receives events from external platforms.

## Policies & Mandatory Rules

When implementing backend domain behavior, use Effect services and layers. When Effect API usage is uncertain, read the locally installed documentation in `node_modules/effect/AGENTS.md` and `node_modules/effect/ai-docs/` before writing code.

When writing or changing database tests, use PGlite for fast tests and keep PostgreSQL as the production database contract; do not treat PGlite as the production database.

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
```
