# Channel settings

Channel settings let a user configure channel-scoped DS behavior without leaving the chat product model.

## Sub-features

- `settings-open` opens the settings panel for the active channel.
- `settings-purpose` edits the shared Channel purpose.
- `settings-inspect` controls whether Channel members see the Tickets tab.
- `settings-wiki` lets owners and admins show the read-only Wiki tab to members. It defaults to off even when files exist.
- `settings-router` enables or disables the DS router for that channel.
- `settings-prompt` edits the channel-specific router instruction.
- `settings-agent-details` chooses whether concise agent details appear inside threads.
- `settings-save` persists changes through the server API.
- `settings-cancel` discards unsaved changes.

## How to get to it (user POV)

- Open a channel and choose the settings control in the channel header.
- Edit the Channel purpose, Inspect or Wiki under General.
- Edit the Channel prompt, router toggle, or progress details under Router.
- Save or cancel the changes.

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Open.** `control-dstag browser click --role button --name 'Open #general settings'`. The General tab shows the Channel purpose, Inspect and Wiki.
- **Purpose.** `control-dstag browser click --role button --name "Edit Channel purpose"` → `control-dstag browser fill --role textbox --name "Channel purpose" --value "Release coordination"` → `control-dstag browser click --role button --name "Save Channel purpose"` → `control-dstag browser wait --text "Release coordination"`. The saved purpose appears.
- **Views.** `control-dstag browser check --role checkbox --name Inspect` → `control-dstag browser check --role checkbox --name Wiki` → `control-dstag browser click --role button --name 'Back to #general'` → `control-dstag browser reload` → `control-dstag browser wait --role button --name Tickets` → `control-dstag browser wait --role button --name Wiki`. Both tabs survive reload.
- **Cancel a draft.** `control-dstag browser click --role button --name 'Open #general settings'` → `control-dstag browser click --role tab --name Router` → `control-dstag browser click --role button --name "Edit Channel prompt"` → `control-dstag browser fill --role textbox --name "Channel prompt" --value "Draft"` → `control-dstag browser click --role button --name Cancel` → `control-dstag browser wait --role button --name "Edit Channel prompt"`. The editor closes without saving the draft.
- **Save instructions.** `control-dstag browser click --role button --name "Edit Channel prompt"` → `control-dstag browser fill --role textbox --name "Channel prompt" --value "Start each reply with Hello"` → `control-dstag browser click --role button --name "Save Channel prompt"` → `control-dstag browser wait --text "Start each reply with Hello"`. The instruction is visible in Router.
- **Routing.** `control-dstag browser uncheck --role checkbox --name "Enable DS router"` → `control-dstag browser check --role radio --name "Show concise details in threads"` → `control-dstag browser reload` → `control-dstag browser click --role tab --name Router` → `control-dstag browser snapshot`. The router is unchecked, the prompt persists and concise details are selected.

## Gotchas

- Only owners and admins can change settings. Use fresh runs to test defaults.
- A disabled Router is a separate setting from hidden progress details.
