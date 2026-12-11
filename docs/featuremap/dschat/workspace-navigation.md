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

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- The backend workspace has the default channel list.

- **Open channel.** Click the channel named `agents` in the `Channels` navigation. The header reads `agents` and the composer placeholder targets `#agents`.
- **Return channel.** Click `general`. The header and composer target `#general` again.
- **Shell proof.** The sidebar shows only workspace identity, channels, and the current user.
- **Placeholder proof.** Workspace rail items, Agents panels, Activity/Tasks/More entries, and non-functional plus buttons are absent.

## Gotchas

- Do not treat an Agents panel or operations dashboard as part of Slack-like navigation.
- Visible icons are not proof of functionality.
- Unread state is local until the backend owns read states.
