# Workspace navigation

Workspace navigation lets a user orient themselves in the workspace, move between channels, and understand unread activity in a familiar Slack-like sidebar.

## Sub-features

- `workspace-shell` shows workspace identity, the workspace rail, and the current user.
- `channel-list` shows public and private channels.
- `channel-switch` changes the active channel.
- `channel-unread` shows unread or mention counts.
- `channel-read` clears unread state when the user opens a channel.

## How to get to it (user POV)

- Choose a channel in the `Channels` section of the sidebar.
- Choose the workspace identity or rail item when those surfaces exist.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- The fixture has unread activity in at least one channel.

- **Open channel.** Click the channel named `agents` in the `Channels` navigation. The header reads `agents` and the composer placeholder targets `#agents`.
- **Unread proof.** After opening the channel, its unread or mention count is cleared while unrelated channel counts remain unchanged.
- **Return channel.** Click `general`. The header and composer target `#general` again.
- **Placeholder proof.** If workspace rail items or plus buttons are visible but do nothing, report them as `placeholder` rather than verified features.

## Gotchas

- Do not treat an Agents panel as part of Slack-like navigation.
- Visible icons are not proof of functionality.
- Local unread state resets on reload.
