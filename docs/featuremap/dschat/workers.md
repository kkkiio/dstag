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

## Driving it with control-dstag

Preconditions:

- Use `control-dstag launch --fixture general` in bdd mode. Start with no workers assigned.

- **Add.** `control-dstag browser click --role button --name 'Open #general settings'` → `control-dstag browser click --role tab --name Workers` → `control-dstag browser click --role button --name "Add worker"` → `control-dstag browser select --role combobox --name Worker --value reviewer` → `control-dstag browser click --role button --name "Save worker"` → `control-dstag browser wait --role group --name reviewer`. The reviewer group appears with Enable reviewer checked.
- **Describe.** `control-dstag browser click --role button --name "Edit Description"` → `control-dstag browser fill --role textbox --name Description --value "Review release notes"` → `control-dstag browser click --role button --name "Save Description"` → `control-dstag browser wait --text "Review release notes"`. The description appears beside the selected worker.
- **Disable.** `control-dstag browser uncheck --role checkbox --name "Enable reviewer"` → `control-dstag browser reload` → `control-dstag browser click --role tab --name Workers` → `control-dstag browser snapshot`. The switch remains off and the description is still present.
- **Remove.** `control-dstag browser click --role button --name "Remove worker"` → `control-dstag browser click --role button --name "Confirm removal"` → `control-dstag browser wait --text "No workers added."`. The empty state replaces the group.

## Gotchas

- The default reviewer fixture already has this worker. Use general for the add path.
- Deployment-specific fields vary by worker type. Test delegation using [DS participation](agent-participation.md).
