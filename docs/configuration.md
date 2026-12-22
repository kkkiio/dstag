# Configuration

Start with the [deployment guide](../deploy/README.md). Docker Compose reads the variables listed in [docker-compose.yml](../docker-compose.yml) from your shell or `.env`. With Helm, use `server.env` for ordinary settings and `server.secrets.existingSecret` for credentials.

## Sign-in

The local Compose setup uses email and password. For passwordless sign-in, set these server variables before starting dstag.

| Variable            | Value                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `DS_PUBLIC_ORIGIN`  | The HTTPS origin users open, such as `https://chat.example.com`, without a trailing slash. |
| `DS_PASSKEY_SECRET` | A stable random secret of at least 32 bytes. Keep it across restarts.                      |

For email sign-in links, set `DS_MAIL_ACCOUNT` to your Cloudflare account ID, `DS_MAIL_TOKEN` to a sending token and `DS_MAIL_FROM` to the sender address. List the permitted email addresses in `DS_SIGNUP_EMAILS`, separated by commas. Sign-in links work on any device or browser and expire after 10 minutes.

Without email delivery, run `dstag activate-user` in the server container with `DS_EMAIL` and optionally `DS_NAME` set. Give the one-time link only to the intended user. It expires after 24 hours.

After signing in, open **Account settings** from the avatar menu to register a passkey or check when it was last used.

## Attachments

Chat image blobs live under `DS_FILES_ROOT` (default `.local/files`). Set `DS_FILES_KEY` to a stable signing secret for presigned upload URLs; when unset the server reuses `DS_PASSKEY_SECRET` and otherwise uses a local development fallback. Compose and Helm mount `/home/node/files`.

## Assistant

Set `DS_TEAM_NAME` to change the workspace name. Set `DS_ROUTER_API_KEY` to a DeepSeek API key to enable replies. The default `DS_ROUTER_MODEL` is `deepseek-v4-flash`.
With a flash model, the Router also has hosted web search and web fetch.

To rename the assistant across all channels, set `DS_ROUTER_NAME=rc1` and restart the server. Mention it with `@rc1`.

## Workers

Copy [workers.example.yaml](../deploy/workers.example.yaml) and keep the workers you need. Set `configurable_by` on each worker to choose who can add, edit, disable or remove it in a Channel.

- `workspace_admin` (default) requires both a workspace admin listed in `DS_WORKSPACE_ADMINS` and an owner or admin role in that Channel. Use this for privileged workers such as SSH agents.
- `channel_admin` lets any Channel owner or admin configure the worker. Choose this only when every Channel may use the worker’s credentials, repository access and billing account.

Each worker definition omits `type` and always runs dstag's built-in agent loop. It selects an execution environment by name from `environments`, and sets `model` (`opencode-go/glm-5.3` or `opencode/glm-5.3`), `thinking` (`low`, `high` or `max`), and the environment variable named by `api_key_env` for the model credential.

- `ssh` environments run bash on an existing SSH host. Mount the SSH key and known hosts file at the configured paths.
- `local` environments run bash directly on the dstag server host in `cwd`, as the server process user. Anyone who can configure or use a local worker has that user's shell access; prefer `workspace_admin` and trusted deployments only.

GitHub access is optional. Mount the App private key on the server and specify repositories and permissions per worker.

```yaml
environments:
  local:
    type: local
    cwd: /workspace
workers:
  local-agent:
    configurable_by: workspace_admin
    environment: local
    model: opencode-go/glm-5.3
    thinking: high
    api_key_env: OPENCODE_API_KEY
```

For Compose, set `DS_WORKERS_FILE` to the YAML file on the host and add any required credential mounts to the server service. For Helm, set `server.workersConfigMap` to a ConfigMap containing `workers.yaml`. Each `server.workerSecrets` entry specifies a Secret `name` and a `mountPath`.

Restart the server after changing the file. Choose **Channel settings → Workers → Add worker**, select a worker, and describe when the Router should use it. New Channels start empty. Disabling preserves the description. Removing a worker from the deployment clears its selections across all Channels. Changing who can configure a worker leaves existing selections in place.

## Remote MCP servers

Open **Channel settings → MCP** to add, test, disable or remove a server. Enabled tools are available to the Channel Router. Choose a scope appropriate for every member who can ask the Router for information.

For GitHub, configure `integrations.github` in the workers file and set `DS_WORKSPACE_ADMINS` to a comma-separated list of account IDs from `GET /api/me`. A workspace admin must also be an owner or admin of the Channel to configure its GitHub connection. With no IDs configured, nobody can add a GitHub installation to a Channel.

Choose an installation and select up to 500 repositories, or choose **All repositories** to follow its current and future access. The GitHub App supplies credentials automatically. Each Channel can use a different selection. The default `X-MCP-Readonly: true` header limits the tools GitHub advertises. Removing it can enable writes allowed by the App. Test the connection to inspect the available tools.

For other Streamable HTTP servers, add trusted endpoint URLs to `integrations.mcp_urls` in the same file and restart the server. Channel owners and admins can choose these endpoints and add request headers.

```yaml
integrations:
  mcp_urls:
    - https://tools.example.com/mcp
```

Custom headers are stored in PostgreSQL. Keep database backups private. Saved credential values are masked in the editor. GitHub installation tokens are short-lived and stay in server memory.
