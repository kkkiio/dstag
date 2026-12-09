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
│   ├── agents-devin/             # Devin agent integration package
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

- **Channel** — An isolated conversation space with its own agents and configuration.
- **Thread** — A sequence of messages associated with a source URL.
- **Trigger** — A reasoned event that causes the agent system to process one or more messages.
- **Router Agent** / **Main Agent** — The user-facing agent that delegates work.
- **Worker Agent** — An external or opaque agent that executes delegated tasks.
- **Gateway** — The service boundary that receives messages from external platforms.

## Policies & Mandatory Rules

Use Effect services and layers for backend domain behavior. When Effect API usage is uncertain, read the locally installed documentation in `node_modules/effect/AGENTS.md` and `node_modules/effect/ai-docs/` before writing code.

Use PGlite for fast tests and keep PostgreSQL as the production database contract.

## Operation Guide

```bash
just check
just fmt
just test
```