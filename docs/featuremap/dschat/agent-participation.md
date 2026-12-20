# DS participation

DS participates in a Channel through thread replies. See [Router Agent receipts and typing](agent-progress.md) for message feedback.

## Sub-features

- `ds-identity` renders DS messages with the DS name/avatar and an `APP` marker.
- `ds-acknowledgement` can confirm a handoff in the thread.
- `ds-completion` replies in the thread when the work reaches a terminal report.
- `ds-natural-message` renders user-facing Outbox content as ordinary conversation text.
- `ds-no-operational-surface` keeps approvals, assignments, session status, and audit entries out of chat.
- `ds-thread-details` optionally exposes only concise natural-language status lines in thread context.

## How to get to it (user POV)

- Send a message containing `@ds` in a channel where the router is enabled.
- Open the resulting thread.
- Read DS replies alongside ordinary user messages.

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Ordinary conversation.** `control-dstag chat send --text "Build ready"` → `control-dstag chat thread --text "Build ready"` → `control-dstag browser snapshot`. The thread shows Alice's message. Close it with `control-dstag browser click --role button --name 'Close thread'`.
- **Mention.** `control-dstag agent prompt --text "check the deployment"`. Alice's @ds request appears at the top of the opened thread.
- **Acknowledgement.** `control-dstag browser wait --thread --text "I'll look into that." --exact`. DS appears as an APP participant.
- **Result.** `control-dstag browser wait --thread --text 'Reviewed the request: check the deployment' --exact` → `control-dstag browser snapshot`. Both replies appear in the same thread. Progress details are hidden by default.
- **Persistence.** `control-dstag browser reload` → `control-dstag chat thread --text "@ds check the deployment"` → `control-dstag browser wait --thread --text "Reviewed the request"`. The replies survive reload. Use `control-dstag transcript --json` to find the root ID and read the replies with `transcript --root ID`.

## Gotchas

- The default reviewer produces predictable replies. Use a live run for questions that need model judgment.
- Check the acknowledgement and the report separately. A receipt alone proves neither.
