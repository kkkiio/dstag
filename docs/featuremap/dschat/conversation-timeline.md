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

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- `#general` contains several messages.

- **Latest position.** Load the app. The timeline is near the latest message.
- **Top state.** Scroll the timeline to the top. A compact beginning-of-channel state and date divider are visible.
- **Reaction proof.** Hover a message and choose the reaction action. A reaction count appears; choosing it again removes the reaction. Reload the page and confirm the server-backed state matches the last toggle.
- **Thread entry.** Hover a message and choose `Reply in thread`. The thread panel opens for that message.
- **Clean proof.** No ticket, eval, assignment, mandate, source, session, approval, or integration identifier is visible in the timeline.
- **Responsive proof.** Capture `1440x900` and `900x800` screenshots. The channel name, topic, actions, and messages must not overlap.

## Gotchas

- DS/router natural-language replies are allowed in conversation; execution metadata is not.
- Visible edit/delete/share/save/pin actions that do nothing should be hidden or reported as placeholders.
- Auto-scroll must not prevent manual reading of older messages.
