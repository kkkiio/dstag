# Composer

The composer lets a user write and send channel messages with Slack-like keyboard behavior, preserve drafts, and explicitly address DS through `@ds`.

## Sub-features

- `composer-write` accepts text in the active channel.
- `composer-draft` preserves unfinished drafts per channel.
- `composer-send` posts the user's message to the server.
- `composer-enter` sends on Enter and inserts a newline on Shift+Enter.
- `composer-ds-mention` recognizes `@ds` as the only explicit agent/router handoff.
- `composer-ds-insert` inserts `@ds` through the Ask DS affordance.
- `composer-clear` clears the draft after sending.

## How to get to it (user POV)

- Click the message input at the bottom of a channel.
- Type a message and press Enter or choose Send.
- Choose `@ds` or type it when the user wants DS to act.

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Draft.** `control-dstag browser fill --placeholder "Message #general" --value "Review pending"` → `control-dstag browser reload` → `control-dstag browser snapshot`. The draft remains in the composer.
- **Newline.** `control-dstag browser fill --placeholder "Message #general" --value "Line one"` → `control-dstag browser press --key Shift+Enter` → `control-dstag browser press --key X` → `control-dstag browser press --key Enter`. A single post contains both lines. The composer clears.
- **Send button.** `control-dstag browser fill --placeholder "Message #general" --value "Ready"` → `control-dstag browser click --role button --name Send --exact` → `control-dstag browser wait --text Ready --exact`. The timeline shows the new post.
- **Mention.** `control-dstag browser click --role button --name "@ds" --exact` → `control-dstag browser snapshot`. The draft includes the DS mention.
- **Upload.** `control-dstag browser upload --path web/public/icon-192.png` → `control-dstag browser snapshot`. Check the pending attachment before sending.

## Gotchas

- Close the thread before targeting Send by name. Use `--thread` to address the reply composer.
