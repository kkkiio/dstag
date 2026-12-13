# dstag

![DS Chat conversation and thread](docs/chat.png)

dstag is a shared workspace for teams and agents. [DS Chat](web/README.md) is the recommended built-in way to talk to your team and inspect agent work in a Channel.

## Installation

Use MoonBit with the native toolchain, Node.js 24, pnpm 10, `just` and a **fresh PostgreSQL 16 database**. This version does not upgrade the previous TypeScript schema. The old Docker Compose stack does not serve this Web API.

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
(cd server && DS_LOCAL_HTTP=1 ./_build/native/debug/build/cmd/server/server.exe)
```

In a second terminal at the repository root, run `pnpm --dir web preview`. Open the displayed URL, sign in and create a Channel. Use the member button to add an existing account by email.

Post a message, open its thread to reply, or react with an emoji. `@ds` marks a request for routing. The server converts messages into Triggers asynchronously and delivers queued agent replies. It does not yet run model evaluations or start external workers automatically. Tickets displays existing work, including the mandate and assignment history, and is empty until work is accepted.

## Inspiration

- [DeepSeek Superagent](https://github.com/deepseek-ai/dsh-superagent-prototype)
