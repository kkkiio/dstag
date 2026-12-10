# Composer

The composer lets a user write and send channel messages with Slack-like keyboard behavior, preserve drafts, and explicitly address ds-tag through `@ds`.

## Sub-features

- `composer-write` accepts text in the active channel.
- `composer-draft` preserves unfinished drafts per channel.
- `composer-send` appends the user's message locally.
- `composer-enter` sends on Enter and inserts a newline on Shift+Enter.
- `composer-ds-mention` recognizes `@ds` as the explicit agent/router handoff.
- `composer-clear` clears the draft after sending.

## How to get to it (user POV)

- Click the message input at the bottom of a channel.
- Type a message and press Enter or choose Send.
- Mention `@ds` when the user wants the workspace agent/router to act.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- The active channel is `#general`.

- **Send plain message.** Fill `Message #general` with `verification plain message` and press Enter. The message appears once and the composer clears.
- **Multiline.** Use Shift+Enter for a newline and confirm the message is not sent early.
- **Draft proof.** Type a draft in one channel, switch away, return, and confirm the draft remains.
- **Plain mention boundary.** Send a message without `@ds`; no agent handoff should occur.
- **ds handoff.** Send `@ds please investigate this`. The product may show one concise acknowledgement or pending state, but should not open a dense supervision dashboard.

## Gotchas

- `@ds` is the target user-facing handle. Do not treat `@router` or `@devin` as the primary interface.
- Do not add persistent helper copy explaining keyboard behavior or agent routing.
- Attachment, emoji picker, and mention autocomplete are not required until explicitly requested.
