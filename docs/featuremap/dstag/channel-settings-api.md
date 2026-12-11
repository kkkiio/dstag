# Channel settings API

The channel settings API configures dstag behavior scoped to a channel. It is the server-backed contract used by dschat channel settings.

## Sub-features

- `settings-read` returns effective channel settings.
- `settings-patch` applies a partial update and returns effective settings.
- `settings-defaults` fills missing values with router enabled, empty prompt, and hidden details.
- `settings-router-enabled` controls whether `@ds` handoffs invoke the router model.
- `settings-router-prompt` adds channel-specific instructions to router evaluation.
- `settings-detail-visibility` controls whether concise thread agent details are projected.

## How to get to it (user POV)

- As an API client, call `GET /api/channels/:channelId/settings`.
- As an API client, call `PATCH /api/channels/:channelId/settings` with only the fields that should change.
- `:channelId` may be either the numeric channel id or the channel alias.

## Driving it with curl

Preconditions:

- The dstag server is healthy at `http://127.0.0.1:3000`.
- The `general` channel exists.

- **Default proof.** Run `curl http://127.0.0.1:3000/api/channels/general/settings`. The response contains router enabled, an empty prompt, and hidden agent details.
- **Patch proof.** Run `curl -X PATCH -H 'content-type: application/json' -d '{"router":{"enabled":false},"presentation":{"agentDetailVisibility":"thread"}}' http://127.0.0.1:3000/api/channels/general/settings`. The response returns the updated effective settings.
- **Persistence proof.** Repeat the GET request. The same values are returned.
- **Partial proof.** Patch only `{"router":{"enabled":true}}`. The prompt and presentation values are preserved.
- **Behavior proof.** With the router disabled, post an `@ds` message. The router model is not invoked and no ticket or assignment is created.
- **Prompt proof.** With a channel prompt configured, post an `@ds` message. The router evaluation receives that channel-specific instruction.

## Gotchas

- Settings persist in `channels.config.settings`; do not create a parallel settings store.
- Disabled handoffs are recorded internally as ignored decisions so they do not re-enter the backlog when the router is re-enabled.
- The API must not expose approvals, session logs, raw tool traces, or internal execution identifiers.
