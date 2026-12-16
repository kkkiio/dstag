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

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- The Channel has a Ticket accepted by DS, or the test setup creates one with `DS has accepted Alice's request as "<title>"`.

- **Inspect toggle proof.** With Inspect off, the `Tickets` tab is absent. Enable Inspect and return to Chat; the `Tickets` tab appears.
- **List proof.** Open `Tickets`; the accepted Ticket title is visible under `Open` or `Ended`.
- **Detail proof.** Select the Ticket; `Ticket details` shows the original mandate scope and any progress report.
- **Read-only proof.** The page shows `Read only`, the details panel has no textboxes, and the only action is `Close details`.
- **Empty proof.** In a Channel with no accepted work, `Tickets` shows `No tickets yet`.
- **Channel isolation proof.** A Ticket created in one Channel is not shown in a different Channel.
- **Filter proof.** Typing a non-matching value in the Tickets filter shows `No matching tickets`.

## Gotchas

- Tickets are read-only; editing, reassigning, stopping, or approving work belongs in Chat and Router flows.
- Do not show approvals, assignment state strips, session logs, tool transcripts, or internal execution identifiers as Ticket content.
- Tickets are scoped to the current Channel and do not provide cross-Channel search or a global operations console.
- Disabling Inspect must hide the Tickets tab and real Ticket data from Channel members.
