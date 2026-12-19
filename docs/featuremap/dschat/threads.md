# Threads

Threads let a user move detailed discussion into a side panel, read replies, reply in context, and optionally see restrained DS activity details.

## Sub-features

- `thread-open` opens a thread from a reply count or reply action.
- `thread-context` shows the root message.
- `thread-replies` shows ordinary conversation replies in order.
- `thread-reply-send` posts a reply to the server.
- `thread-close` closes the panel.
- `thread-agent-details` optionally shows concise DS status lines.
- `thread-responsive` remains usable at narrower widths.

## How to get to it (user POV)

- Choose a reply count under a message.
- Choose `Open thread` on a message. Drag the divider or focus it and use the arrow keys. Choose `Expand thread` to use the whole conversation area.
- Use the reply composer at the bottom of the thread panel.
- Choose the close button to dismiss the panel.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- At least one conversation has replies.

- **Open proof.** Choose the reply count. The `Thread` heading, root message, and existing replies appear.
- **Reply proof.** Fill `Reply…` and press Enter. The reply appears once in the thread and the input clears.
- **DS participant proof.** In a completed `@ds` handoff, DS acknowledgement and completion messages render as ordinary thread messages with the DS identity.
- **Details hidden proof.** With default channel settings, no `Agent details` section appears even after a completed handoff.
- **Details enabled proof.** Enable `Show concise details in threads`, complete a `@ds` handoff, and open the thread. Only short natural-language status lines appear.
- **Close proof.** Choose `Close thread`. The panel disappears.
- **Responsive proof.** At `900x800`, resize the thread and reopen it to check the saved split. Expand and restore the conversation. At `390x740`, confirm the thread fills the screen, the reply draft survives, and the back arrow returns to the conversation.

## Gotchas

- The root message appearing in both timeline and thread panel is expected.
- Do not add ticket, eval, assignment, mandate, source, session, journal, or subscription metadata to the thread surface.
- Agent details are not a waterfall of tool calls, approvals, or audit events.
- Follow/unread thread behavior is out of scope unless explicitly requested.
