# Conversation timeline

The conversation timeline lets a user read channel messages in a clean Slack-like stream, react to messages, and stay anchored near the latest activity.

## Sub-features

- `channel-header` shows channel name, privacy, topic, search, and settings.
- `channel-start` shows a compact beginning-of-channel state.
- `message-render` shows author, avatar, timestamp, and body.
- `date-divider` separates days.
- `timeline-latest` opens near the latest message.
- `reaction-display` shows reaction emoji and counts.
- `reaction-toggle` toggles the current user's reaction through the server.
- `message-reply-action` opens the thread panel from a message.

## How to get to it (user POV)

- Open any channel.
- Scroll the timeline.
- Hover or keyboard-focus a message and choose reply or reaction actions.
- Choose an existing reaction pill to toggle it.

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Start.** `control-dstag browser wait --text "Start the conversation."`. The empty Channel has a composer.
- **Post.** `control-dstag chat send --text "Ready to ship"` → `control-dstag browser snapshot`. Alice, the time, date divider and message are visible.
- **React.** `control-dstag browser click --post "Ready to ship" --title "Add reaction"` → `control-dstag browser click --post "Ready to ship" --role button --name "✅" --exact` → `control-dstag browser wait --role button --name "✅ 1"`. The reaction shows a count of one.
- **Withdraw.** `control-dstag browser reload` → `control-dstag browser click --role button --name "✅ 1"` → `control-dstag browser wait --role button --name "✅ 1" --hidden`. Alice’s reaction disappears.
- **Reply action.** `control-dstag browser click --post "Ready to ship" --title "Open thread"`. A thread opens for this message.

## Gotchas

- A DS receipt beside the timestamp is independent of a member’s emoji reaction.
