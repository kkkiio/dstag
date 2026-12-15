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

### Run with Kubernetes

```bash
helm upgrade --install dstag deploy/helm/dstag --wait \
  --set postgresql.auth.existingSecret=dstag-db \
  --set postgresql.auth.passwordKey=password
```

### Workers

Set `DS_WORKERS_FILE` to a [YAML file](deploy/workers.example.yaml) and grant named workers to specific Channel IDs. For Helm, set `server.workersConfigMap` to a ConfigMap containing `workers.yaml` and mount credentials with `server.workerSecrets` entries containing `name` and `mountPath`. Restart the server after changing the file.

Channel owners and admins can enable workers and describe when to use them under **Channel settings → Workers**.

## Usage

Post a message with `@ds`, open its thread to reply, or react with an emoji. To rename the assistant across all channels, set `DS_ROUTER_NAME=rc1` and restart the server. Mention it with `@rc1`.

## Inspiration

- [DeepSeek Superagent](https://github.com/deepseek-ai/dsh-superagent-prototype)
