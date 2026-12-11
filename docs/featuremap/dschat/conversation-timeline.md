# Conversation timeline

The conversation timeline lets a user read channel messages in a familiar Slack-like stream, react to messages, and stay anchored near the latest activity.

## Sub-features

- `channel-header` shows channel name, privacy, topic, and concise channel actions.
- `channel-start` shows a compact beginning-of-channel state.
- `message-render` shows author, avatar, timestamp, and body.
- `date-divider` separates days.
- `timeline-latest` opens near the latest message.
- `reaction-display` shows reaction emoji and counts.
- `reaction-toggle` toggles the current user's reaction.
- `message-reply-action` opens the thread panel from a message.

## How to get to it (user POV)

- Open any channel.
- Scroll the timeline.
- Hover a message and choose reply or reaction actions.
- Choose an existing reaction pill.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- `#general` contains several messages and at least one reaction.

- **Latest position.** Load the app. The timeline is near the latest message.
- **Top state.** Scroll the timeline to the top. A compact beginning-of-channel state and date divider are visible.
- **Reaction proof.** Click an existing reaction pill. The count changes once and reverses when clicked again.
- **Thread entry.** Hover a message and choose `Reply in thread`. The thread panel opens for that message.
- **Responsive proof.** Capture `1440x900` and `900x800` screenshots. The channel name, topic, actions, and messages must not overlap.

## Gotchas

- Do not add source, ticket, eval, or assignment metadata to the main timeline unless explicitly requested.
- Visible edit/delete/share/save/pin actions that do nothing should be hidden or reported as placeholders.
- Auto-scroll must not prevent manual reading of older messages.
