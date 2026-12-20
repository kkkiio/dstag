# Tickets

The Tickets tab gives Channel members a read-only view of work accepted by DS, including the mandate scope, assignments, and progress reports.

## Sub-features

- `tickets-inspect-toggle` shows the `Tickets` tab to Channel members only when Inspect is enabled in Channel settings.
- `tickets-list` groups Channel Tickets by `Open` and `Ended` with title, worker or source, status, and update time.
- `tickets-filter` filters loaded Tickets by ticket text, title, worker, or source.
- `tickets-detail` shows the selected Ticket's mandate scope, assignments, progress report, outcome, and reason.
- `tickets-read-only` prevents editing or operating work from the Ticket surface.
- `tickets-channel-scope` shows only Tickets from the current Channel.

## How to get to it (user POV)

- As a Channel owner or admin, enable `Inspect` in `Channel settings → General`.
- Open the `Tickets` tab in the Channel header.
- Select a Ticket to open `Ticket details`.
- Use `Close details` to return to the list.

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Enable.** `control-dstag browser click --role button --name 'Open #general settings'` → `control-dstag browser check --role checkbox --name Inspect` → `control-dstag browser click --role button --name 'Back to #general'` → `control-dstag browser click --role button --name Tickets` → `control-dstag browser wait --text "No tickets yet"`. Tickets is visible and empty.
- **Create.** `control-dstag browser click --role button --name Chat --exact` → `control-dstag agent prompt --text "check the deployment"` → `control-dstag browser wait --thread --text "Reviewed the request"` → `control-dstag browser click --role button --name "Close thread"` → `control-dstag browser click --role button --name Tickets`. The deployment request appears in the list.
- **Filter.** `control-dstag browser fill --role searchbox --name "Filter tickets" --value deployment` → `control-dstag browser wait --text "check the deployment" --exact`. The matching title remains visible.
- **Detail.** `control-dstag browser click --text "check the deployment" --exact` → `control-dstag browser wait --role heading --name "Ticket details"` → `control-dstag browser snapshot`. Read the mandate and the assignment report. Close with `control-dstag browser click --role button --name "Close details"`.

## Gotchas

- A ready worker report can appear under Open. Check the displayed status before claiming the Ticket ended.
- Ticket details are read only. Change the request in its original conversation.
