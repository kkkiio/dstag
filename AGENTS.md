# dstag AGENTS.md

## Project Structure Guide

### Repo Structure & Important Files

```text
.
├── web/                          # React + Vite; see web/README.md for the product model
│   └── src/Workspace.tsx          # Current workspace, mounted by src/main.tsx
├── server/                       # MoonBit native backend
│   ├── cmd/server/               # Production model and worker configuration
│   ├── application/              # API, background workers and setup commands
│   ├── api/                      # MoonBack routes, MoonDark auth and sessions
│   ├── channels/                 # Core Channel and Source configuration
│   ├── dschat/                   # Membership, messages, replies, reactions, transactional events
│   ├── tickets/                  # Read-only Channel projections
│   ├── sources/dschat/           # Chat events to Triggers; Outbox to agent replies
│   ├── orchestration/            # Intake, Eval, Decision and Ticket writes
│   ├── jobs/                     # Router and worker queues
│   ├── orchestrator_tools/       # Eval-scoped Pi CodeMode tools
│   ├── router_agent/             # Eval scheduling and Pi Router sessions
│   ├── worker_scheduler/         # Assignment execution and Input delivery
│   ├── xml_prompt/               # Pseudo-XML Router and Worker prompt formatting
│   ├── workers/config.mbt        # Worker definitions and Channel grants
│   ├── workers/agent/            # Built-in Worker agent loop
│   ├── workers/environments/     # Bash execution environments (ssh and local)
│   └── session_journal/          # PostgreSQL Pi Journal
├── migrations/                   # Versioned PostgreSQL migrations and schema snapshots
├── e2e/                          # Cucumber scenarios for the MoonBit server and Web
├── .env			  # Live test config (git ignored)
├── deploy/
│   ├── README.md                 # Docker Compose and Kubernetes setup
│   └── helm/dstag/               # Kubernetes/Helm deployment configuration
├── docs/
│   ├── configuration.md          # Sign-in, assistant and worker settings
│   ├── research/                 # Research notes and design exploration
│   └── featuremap/               # User-facing feature verification map
├── justfile                      # Commands for server/ and web/
├── package.json                  # Workspace scripts and Pi CodeMode dependency
├── pnpm-workspace.yaml           # pnpm workspace definition
└── tsconfig.base.json            # Shared TypeScript compiler options
```

For backend changes, start in `server/`. For Channel views, read [the Web product model](web/README.md) and follow `web/src/main.tsx` to `Workspace.tsx`.

For membership and event flow, see [dschat](server/dschat/README.md). For routing and authorization of work, see [orchestration](server/orchestration/README.md).

## Domain Language

- **Channel** — The collaboration and authorization scope for people, Sources, model settings, Tickets and Memory, not an external chat room.
- **Thread** — A source-native, time-ordered consistency boundary grouping related Triggers.
- **Trigger** — An event in a Channel, including Source activity and Worker outcomes.
- **Input** — A typed piece of context delivered to a Ticket.
- **Eval** — A frozen batch of one Thread's Triggers evaluated in one Router turn.
- **Notice** — A Router announcement that a human follow-up is owned by a live Ticket; it takes no Eval and may only be stopped at the person's request.
- **Decision** — A recorded action or disposition for one primary Trigger in an Eval. Optional Triggers may have no Decision.
- **Mandate** — The immutable authorization under which a Ticket may be executed.
- **Ticket** — A unit of authorized work whose state is independent of any particular agent session.
- **Assignment** — One binding of a Ticket to a worker AgentSession or execution attempt.
- **Brief** — The first message delivered to a Worker for an Assignment: the Ticket, its Mandate, the execution environment and the initial Inputs.
- **Subscription** — A many-to-many association between Tickets and Threads that helps the Router identify related work.
- **AgentSession** — A concrete agent run session binding one continuous context/journal, with a lifecycle that can start, resume, and end. Crash recovery resumes the same AgentSession; a deliberate ContextReset creates a new one.
- **FilterPolicy** — A source-scoped deterministic rule that filters or admits incoming Triggers before semantic evaluation.
- **Outbox** — The durable queue for Router-generated replies to external Sources.
- **OutboxMessage** — A queued outbound reply containing content, delivery status, and a snapshot of its concrete target.
- **Source** — A configured external event-stream instance that can translate platform events into Triggers.
- **Chat Message** — A dschat-native conversation item with its own identity, content and reply history, not a Trigger.
- **Gateway** — The service boundary that receives events from external platforms.

## Policies & Mandatory Rules

### No Comments

No implementation comments in the code, write API docs comments only.

Write docs comments with:

- One sentence describing the purpose
- Examples if applicable
- Explanation of parameters and return values
- Edge cases and error conditions

### No WhiteBox Testing

No whitebox testing, no `*_wbtest.mbt` files allowed.

## Operation Guide

```bash
just check
just fmt
just test
just build
```

With Docker running, use `just dev` to open a development workspace at http://127.0.0.1:5173. Sign in with `alice@example.test` and `dstag-local-dev`. Ctrl+C stops the API and Vite. The isolated PostgreSQL service keeps its data between runs.

For browser tests, start Docker and install Chromium once with `pnpm --dir e2e exec playwright install chromium`. Run `just e2e` for only the Gherkin scenarios, or `just test` for native tests and those scenarios. The suite builds both applications and starts its own PostgreSQL container; it does not use the development database.

### PR Workflow

GitHub PRs are gated by [Codex Review Check](.github/workflows/codex-review-check.yml) (`require-lgtm: true`) and structured by [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md).

When asked to open or update a PR (e.g. after aligning on a design/spec):

1. **Write a high-signal PR description**: Fill out every section of [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) (`Goal`, `Unknown Unknowns & Plan Drifts`, `Visual Explanation & Live Evidence`) as an implementation report for the human — do not restate file-by-file diffs or routine CI test logs.
2. **Self-heal CI & Codex Review in the background**:
   - Wait for checks with `gh pr checks --watch`.
   - If CI or `Codex Review Gate` fails, inspect the failure with `gh run view <run-id> --log-failed`. Fix valid findings (or reply with reasoning and resolve the thread), push, and trigger `@codex review` as instructed until the current `HEAD` receives an LGTM.
   - Update the PR description if fixes introduce new plan drifts or findings worth noting.
3. **Report and follow the requester's direction**:
   - Once CI and `Codex Review Gate` pass on the current `HEAD`, share the PR URL and its status with the requester, then act on their direction for review or merge.
   - Stop early and discuss with the maintainer if the review loop does not pass after 3 rounds or a finding requires changing the agreed design/spec.

### Release

Use the version in `server/moon.mod` for the Git tag and Helm `appVersion`, both prefixed with `v`. Keep `.moon-version` in sync with the tested compiler. Run `just container-test` with Docker and Node.js 24 to build and test a disposable Compose installation.

Pushing a version tag runs the test suite and builds both images on native AMD64 and ARM64 runners. The container images workflow publishes the version tag and `sha-<commit>` after all checks pass; it does not run on `main` pushes.

When asked to cut or release a new version, publish the GitHub Release once verification passes, mirroring the PR direction rule — stop at a draft only when the maintainer asks to review the release notes:

1. Set Helm `appVersion` in `deploy/helm/dstag/Chart.yaml` to `v<version>` and chart `version` to `<version>`, both matching `server/moon.mod`, run `just check`, and commit to `main`.
2. Push the matching version tag: `git tag v<version> && git push origin v<version>`. Wait for the `Container images` workflow on the tag to finish.
3. Verify both `ghcr.io/kkkiio/dstag/server` and `ghcr.io/kkkiio/dstag/web` manifests for `v<version>` and `sha-<commit>`, and record both digest references.
4. Create the GitHub Release with release notes and both digest references: `gh release create v<version> --title v<version> --notes-file <notes>`. Add `--draft` and stop only when the maintainer asked to review.
5. Share the release URL.

Publishing the stable release triggers `.github/workflows/release.yml`, which verifies the tag and version with `deploy/check-version.sh` and promotes those same tested digests to `latest`. GitHub Actions uses the built-in `GITHUB_TOKEN` with `packages: write`; no extra repository secret is required for GHCR.
