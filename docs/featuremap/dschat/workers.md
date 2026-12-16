# Workers

Workers let a Channel owner or admin choose which deployment-defined workers the Router may delegate work to, and describe when each should be used.

## Sub-features

- `workers-add` adds a configured worker to the Channel.
- `workers-details` shows the worker type, model, thinking level, environment, and GitHub access summary.
- `workers-description` edits when the Router should use the worker.
- `workers-enable` enables or disables a worker without losing its description.
- `workers-remove` removes a worker from the Channel after confirmation.
- `workers-permissions` controls which Channel roles can configure each worker type.

## How to get to it (user POV)

- Open a Channel and choose the settings control in the Channel header.
- Open the `Workers` tab.
- Choose `Add worker`, select an available worker, describe when to use it, and choose `Save worker`.
- Edit `Description`, toggle `Enable <worker>`, or choose `Remove worker`.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- The deployment defines the `reviewer` worker and the signed-in user can configure it in the active Channel.

- **Add proof.** In `Channel settings → Workers`, choose `Add worker`, select `reviewer`, and choose `Save worker`. The `reviewer` group is shown with its checkbox checked.
- **Description proof.** Choose `Edit Description`, fill `Review the team's release notes`, and choose `Save Description`. The description appears in the worker group.
- **Disable proof.** Uncheck `Enable reviewer`; the checkbox is unchecked and the description remains visible.
- **Remove proof.** Choose `Remove worker` → `Confirm removal`; `reviewer` disappears and the empty state shows `No workers added.` when no workers remain.
- **Persistence proof.** Reload the workspace; the enabled state and description match the saved values.
- **Delegation proof.** With an enabled worker and the Router enabled, post a `@ds` request; DS delegates work and replies in the thread without exposing worker internals.

## Gotchas

- Workers are defined in deployment configuration (`DS_WORKERS_FILE` or Helm); Channel settings only add, describe, enable, disable, or remove them.
- Removing a worker from the deployment clears its Channel selection across Channels.
- Disabling a worker preserves its description.
- Worker final text and failures reach the Router; the Router decides what to reply in the Channel.
- Do not render worker session logs, approvals, or raw tool traces in chat.
