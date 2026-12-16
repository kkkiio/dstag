# Devin Cloud

Sign in with `devin auth login` as the server user. Verify that `devin acp --help` lists `--cloud`.

Set `DS_WORKERS_FILE` to a [YAML configuration](../../../deploy/workers.example.yaml). Select a Devin model, set `configurable_by` and add the worker under **Channel settings → Workers**. Optional `options` include `org_id`, `repos`, `persona_slug` and `platform`.

Check the account's permissions and pricing before enabling a Channel. Requests and conversation context may be sent to Devin.

## Kubernetes

Use a dedicated Devin account with access to the intended organization. Run `devin auth login` in an isolated local profile. The [CLI login file](https://docs.devin.ai/cli/enterprise/devin-auth) is `$XDG_DATA_HOME/devin/credentials.toml` or `~/.local/share/devin/credentials.toml`. Keep the file private. Anyone with a copy can act as that account.

Mount the file read-only from a Kubernetes Secret at `/home/node/.local/share/devin/credentials.toml` on the server container. For Helm, set `server.devinCliSecret` to a Secret with keys `credentials.toml` and `config.json`. The JSON file can contain just the organization selection, for example `{"devin":{"org_id":"YOUR_ORG_ID"}}`. Restart the server after rotating the Secret and verify `devin auth status` in the new container before enabling the worker.
