# DS participation

DS/router output appears as a normal conversation participant rather than as an operations console.

## Sub-features

- `ds-identity` renders DS messages with the DS name/avatar and an `APP` marker.
- `ds-acknowledgement` replies in the thread when DS accepts a handoff.
- `ds-completion` replies in the thread when the work reaches a terminal report.
- `ds-natural-message` renders user-facing Outbox content as ordinary conversation text.
- `ds-no-operational-surface` keeps approvals, assignments, session status, and audit entries out of chat.
- `ds-thread-details` optionally exposes only concise natural-language status lines in thread context.
- `ds-activity-reaction` adds an agent `👀` reaction to the addressed message while the Router is processing it, then swaps it for `✅` on success or `❌` on failure.
- `ds-activity-typing` shows `DS is thinking…` / `DS is typing…` on the Thread while its Eval is active, and clears it once the Router finishes.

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
- **Receipt proof.** Post an `@ds` request; the original message shows the agent `👀` reaction while processing and then `✅` after a successful reply or delegation.
- **Failure proof.** When the Router cannot complete a request, the agent reaction changes from `👀` to `❌` instead of leaving a stuck in-progress marker.
- **Activity proof.** While the Thread's Eval is active, the Thread shows `DS is thinking…` or `DS is typing…`; after the reply or failure the indicator disappears.

## Gotchas

- Progress chatter, tool output, and intermediate worker messages are not mirrored into chat.
- If no user-facing reply exists, the UI must not invent status messages in the main timeline.
- Operational observability belongs to a future `dstag console`, not dschat.
