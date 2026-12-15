# Devin Cloud

Sign in with `devin auth login` as the server user. Verify that `devin acp --help` lists `--cloud`.

Set `DS_WORKERS_FILE` to a [YAML configuration](../../../deploy/workers.example.yaml). Select a Devin model and grant access to the intended Channels. Optional `options` include `org_id`, `repos`, `persona_slug` and `platform`.

Check the account's permissions and pricing before enabling a Channel. Requests and conversation context may be sent to Devin.
