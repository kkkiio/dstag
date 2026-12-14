# dstag

![DS Chat conversation and thread](docs/chat.png)

dstag is a shared workspace for teams and agents.
[DS Chat](web/README.md) is the recommended built-in way to talk to your team and inspect agent work in a Channel.

## Installation

### Run with Docker Compose

Start PostgreSQL, the API and Web with `docker compose up --build -d`. Create a local account using a password of at least 12 characters.

```bash
read -rs DS_PASSWORD
export DS_PASSWORD
docker compose exec -e DS_PASSWORD -e DS_NAME=Alice -e DS_EMAIL=alice@example.test server dstag add-user
unset DS_PASSWORD
```

Open [DS Chat](http://localhost:8080) and sign in. Set `WEB_PORT` to change the local port. To stop the services and keep your data, run `docker compose down`. Run `just container-test` for an isolated installation and restart check.

### Use published images

Use `snapshot` for the latest tested build of main or `sha-<full commit SHA>` to pin both images to one revision. Sign in to GHCR if the packages are private.

```bash
export VERSION=snapshot
export SERVER_IMAGE=ghcr.io/kkkiio/dstag/server:$VERSION
export WEB_IMAGE=ghcr.io/kkkiio/dstag/web:$VERSION
docker compose pull server web postgres
docker compose up -d --no-build
```

For Kubernetes, set `imageTag` to pin a revision or keep the default `snapshot`. Install [the Helm chart](deploy/helm/dstag) with a pre-created PostgreSQL password Secret. Use a URL-safe password and a fresh database. Set `global.imagePullSecrets[0]` to your registry Secret for private images. Serve Web through HTTPS and configure `server.secrets.existingSecret` for optional agent credentials.

```bash
helm upgrade --install dstag deploy/helm/dstag --wait \
  --set postgresql.auth.existingSecret=dstag-db \
  --set postgresql.auth.passwordKey=password
```

### Run from source

From the repository root, set `DATABASE_URL` to the fresh database. For example, to use a temporary local database:

```bash
docker run --name dstag-local -d -p 127.0.0.1:5433:5432 \
  -e POSTGRES_PASSWORD=local-only postgres:16-alpine
export DATABASE_URL='postgres://postgres:local-only@127.0.0.1:5433/postgres?sslmode=disable'
pnpm install --frozen-lockfile
just build
(cd server && moon run cmd/server -- init)
```

Create a local account with a password of at least 12 characters. Run `add-user` again with a different email for each teammate.

```bash
read -rs DS_PASSWORD
export DS_PASSWORD
(cd server && DS_NAME=Alice DS_EMAIL=alice@example.test moon run cmd/server -- add-user)
unset DS_PASSWORD
```

## Usage

Start the local API in the same shell:

```bash
(cd server && DS_LOCAL_HTTP=1 moon run cmd/server)
```

In a second terminal at the repository root, run `pnpm --dir web preview`. Open the displayed URL, sign in and create a Channel. Use the member button to add an existing account by email.

Post a message, open its thread to reply, or react with an emoji. To ask DS for help, [configure the Router](server/router_agent/README.md) with `DS_ROUTER_API_KEY` before starting the server, then mention `@ds` in Chat. Follow up in the same thread. For diagnostics, enable Inspect in Channel settings to show Tickets. Enable [Devin Cloud](server/workers/devin_cloud/README.md) to run accepted work and receive results in the thread.

## Live browser tests

With Docker running, install Chromium once using `pnpm --dir e2e exec playwright install chromium`. Set `DS_ROUTER_API_KEY` or `DEEPSEEK_API_KEY` in the shell or the root `.env`. For cloud work, sign in to a [Devin Cloud](server/workers/devin_cloud/README.md) account suitable for testing.

| Command                    | What it checks                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `just live --tags @router` | Two teammates get an answer grounded in the thread without creating a Ticket.                                             |
| `just live --tags @cloud`  | Teammates investigate MySQL support on MoonDark main, discuss a C FFI plan in the same thread and stop the investigation. |
| `just live`                | Both scenarios.                                                                                                           |

The cloud scenario needs Git and read access to [MoonDark](https://github.com/kkkiio/moondark). It uses the same revision for both questions. Live runs send synthetic requests to external services and may incur charges, including retries. If interrupted, check Devin for active sessions. The regular `just test` suite runs separately without live calls.

## Inspiration

- [DeepSeek Superagent](https://github.com/deepseek-ai/dsh-superagent-prototype)
