# Devin Cloud

Devin Cloud runs accepted work in a hosted environment and sends results back to the Channel.

## Setup

Install the Devin CLI for the account that runs the server and sign in using `devin auth login`. Verify that `devin acp --help` lists `--cloud`. Enable [routing](../../router_agent/README.md) and set `DS_DEVIN_CLOUD=1` before starting the server.

The default model is `devin-swe21-high` (SWE 2.1 High). Use the following optional settings to select resources available to your Devin account.

| Variable            | Value                    |
| ------------------- | ------------------------ |
| `DS_DEVIN_MODEL`    | Devin version identifier |
| `DS_DEVIN_ORG`      | Organization ID          |
| `DS_DEVIN_REPO`     | Repository selection     |
| `DS_DEVIN_PERSONA`  | Persona slug             |
| `DS_DEVIN_PLATFORM` | Platform identifier      |

Check the selected account's permissions and pricing. Enabling cloud execution can send queued requests and conversation context to Devin.
