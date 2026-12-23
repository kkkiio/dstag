# Channel settings API

Signed-in clients can read accessible Channels and update settings for a Channel they manage.

## Sub-features

- `settings-read` lists effective preferences for the signed-in member.
- `settings-patch` changes selected fields and preserves the others.
- `settings-servant-enabled` controls DS requests independently of progress visibility.

## How to get to it (user POV)

- Read the signed-in account with `GET /api/me`.
- Submit selected fields to `POST /api/channels/:channel/settings` using the same session.

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Read.** `control-dstag api GET /api/me --json`. Find general in channels. Check its purpose, servantEnabled, servantPrompt, inspect, wiki and showProgress.
- **Change.** `control-dstag api POST /api/channels/:channel/settings --data '{"purpose":"Release coordination","servantEnabled":false,"showProgress":true}'`. The response contains `ok: true`.
- **Verify.** `control-dstag api GET /api/me --json` → `control-dstag browser reload` → `control-dstag browser wait --role button --name 'Release coordination'`. Check the saved fields and the Channel header.
- **Partial update.** `control-dstag api POST /api/channels/:channel/settings --data '{"servantEnabled":true}'` → `control-dstag api GET /api/me --json`. Routing resumes and the other fields retain their values.

## Gotchas

- The CLI expands `:channel` to the active numeric Channel ID. Settings updates require owner or admin permissions.
- The Web view may need a reload after an API update.
