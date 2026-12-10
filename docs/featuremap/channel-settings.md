# Channel settings

Channel settings let a user configure the small ds-tag-specific behavior scoped to a channel, especially router behavior and potentially a system prompt, without leaving the Slack-like product model.

## Sub-features

- `settings-open` opens the settings surface for the active channel.
- `settings-router` configures whether and how the router is enabled for the channel.
- `settings-prompt` edits a concise channel-specific system prompt when enabled.
- `settings-save` saves changes and shows a clear success or error state.
- `settings-cancel` discards unsaved changes.

## How to get to it (user POV)

- Open a channel and choose its settings or details control.
- Edit router configuration or system prompt fields.
- Save or cancel the changes.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- A channel settings entry point exists.

- **Open proof.** Open `#general` and choose the channel settings control. A settings surface for `#general` appears.
- **Router proof.** Change the router setting. The control reflects the edited state before save.
- **Prompt proof.** Edit the system prompt field. The entered text remains while the surface is open.
- **Save proof.** Choose Save. A success state appears or the surface closes with changes visible on reopen.
- **Cancel proof.** Make another edit and choose Cancel. The edit is discarded.
- **Missing proof.** If no settings entry exists, report the feature as `missing` rather than inferring it from unrelated controls.

## Gotchas

- Do not turn channel settings into a broad operations dashboard.
- Keep copy concise; avoid long explanations of Trigger/Eval/Ticket internals.
- Backend persistence is out of scope until the control-plane integration exists.
