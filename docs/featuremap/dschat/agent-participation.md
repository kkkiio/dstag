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

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- The backend can complete a deterministic `@ds` handoff.

- **Acknowledgement proof.** Send `@ds please investigate this` and open the thread. DS appears as a normal participant with a concise acknowledgement.
- **Completion proof.** When work finishes, a concise DS completion or failure reply appears in the same thread.
- **Clean proof.** No approval card, assignment state strip, tool transcript, session log, or internal id is rendered as a chat message.
- **Details proof.** With thread details enabled, concise status lines appear only inside the thread's `Agent details` section.

## Gotchas

- Progress chatter, tool output, and intermediate worker messages are not mirrored into chat.
- If no user-facing reply exists, the UI must not invent status messages in the main timeline.
- Operational observability belongs to a future `dstag console`, not dschat.
