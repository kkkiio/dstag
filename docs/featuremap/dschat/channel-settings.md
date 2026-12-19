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

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- `#general` uses default settings before the scenario starts.

- **Open proof.** Open `#general` and choose the channel settings control. A settings panel for `#general` appears.
- **Default proof.** The router is enabled, the prompt is empty, and agent details are hidden.
- **Wiki proof.** Enable Wiki before the first file exists and open the empty index. Hide and show the tab in a Channel with files and confirm the files remain readable.
- **Purpose proof.** Set a Channel purpose, reload, and confirm another Channel member sees it and can expand long text.
- **Purpose clearing proof.** Clear the Channel purpose; the saved Channel instruction remains.
- **Instruction proof.** Set the Channel instruction to `Begin every reply with Ops:` and post a `@ds` request; the DS reply starts with `Ops:`.
- **Router proof.** Change the router setting. The control reflects the edited state before save.
- **Prompt proof.** Edit the channel prompt field. The entered text remains while the panel is open.
- **Detail proof.** Choose `Show concise details in threads`. The radio selection changes before save.
- **Save proof.** Choose Save. The panel closes; reopen it and the same values are present.
- **Cancel proof.** Make another edit and choose Cancel. The edit is discarded.
- **API proof.** After save, `GET /api/channels/general/settings` returns the same values.

## Gotchas

- Do not turn channel settings into a broad operations dashboard.
- Keep copy concise; avoid explanations of Trigger/Eval/Ticket internals.
- Disabling the router must change real server behavior, not only the visible control.
- Channel purpose and Channel instructions are both delivered to the Router in its system prompt; empty values must not add empty prompt sections.
