# Configuration

Start with the [deployment guide](../deploy/README.md). Docker Compose reads the variables listed in [docker-compose.yml](../docker-compose.yml) from your shell or `.env`. With Helm, use `server.env` for ordinary settings and `server.secrets.existingSecret` for credentials.

## Sign-in

The local Compose setup uses email and password. For passwordless sign-in, set these server variables before starting dstag.

| Variable | Value |
| --- | --- |
| `DS_PUBLIC_ORIGIN` | The HTTPS origin users open, such as `https://chat.example.com`, without a trailing slash. |
| `DS_PASSKEY_SECRET` | A stable random secret of at least 32 bytes. Keep it across restarts. |

For email sign-in links, set `DS_MAIL_ACCOUNT` to your Cloudflare account ID, `DS_MAIL_TOKEN` to a sending token and `DS_MAIL_FROM` to the sender address. List the permitted email addresses in `DS_SIGNUP_EMAILS`, separated by commas. Sign-in links work on any device or browser and expire after 10 minutes.

Without email delivery, run `dstag activate-user` in the server container with `DS_EMAIL` and optionally `DS_NAME` set. Give the one-time link only to the intended user. It expires after 24 hours.

After signing in, open **Account settings** from the avatar menu to register a passkey or check when it was last used.

## Assistant

Set `DS_TEAM_NAME` to change the workspace name. Set `DS_ROUTER_API_KEY` to a DeepSeek API key to enable replies. The default `DS_ROUTER_MODEL` is `deepseek-v4-flash`.

To rename the assistant across all channels, set `DS_ROUTER_NAME=rc1` and restart the server. Mention it with `@rc1`.

## Workers

Copy [workers.example.yaml](../deploy/workers.example.yaml) and keep the workers you need. Use the number in `/channels/1` as the Channel ID in `grants`. Each grant lists the workers that Channel may use.

- `server_agent` uses an SSH environment. Mount the SSH key and known hosts file at the configured paths. Supply the model key through the variable named by `api_key_env`.
- `devin_cloud` uses a [Devin account](../server/workers/devin_cloud/README.md).
- GitHub access is optional. Mount the App private key on the server and specify repositories and permissions per worker.

For Compose, set `DS_WORKERS_FILE` to the YAML file on the host and add any required credential mounts to the server service. For Helm, set `server.workersConfigMap` to a ConfigMap containing `workers.yaml`. Each `server.workerSecrets` entry specifies a Secret `name` and a `mountPath`.

Restart the server after changing the file. Channel owners and admins can enable workers and describe when to use them under **Channel settings → Workers**.
