# Workspace navigation

Workspace navigation lets a user orient themselves in DS Chat, move between channels, and understand unread activity in a familiar Slack-like sidebar.

## Sub-features

- `workspace-shell` shows the DS Chat identity and current user.
- `channel-list` shows public and private channels.
- `channel-switch` changes the active channel.
- `channel-unread` shows unread or mention counts when present.
- `channel-read` clears local unread state when the user opens a channel.

## How to get to it (user POV)

- Open DS Chat.
- Choose a channel in the `Channels` section of the sidebar.
- Return to another channel by choosing it in the same list.

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Identity.** `control-dstag browser snapshot`. Check DS Chat, Alice, the Channels navigation and the `# general` heading.
- **New Channel.** `control-dstag browser click --role button --name "New channel"` → `control-dstag browser fill --role textbox --name "Channel name" --value planning` → `control-dstag browser click --role button --name "Create channel"` → `control-dstag browser wait --placeholder "Message #planning"`. The composer targets planning.
- **Switch.** `control-dstag browser click --role button --name general --exact` → `control-dstag browser wait --placeholder "Message #general"` → `control-dstag browser click --role button --name planning --exact`. The active channel and composer change together.

## Gotchas

- Only Channels Alice belongs to are listed. Unread activity needs a second participant. Record that path as skipped if unavailable.
