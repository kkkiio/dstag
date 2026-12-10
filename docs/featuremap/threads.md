# Threads

Threads let a user move detailed discussion into a side panel, read replies, reply in context, and close the panel without losing the main channel layout.

## Sub-features

- `thread-open` opens a thread from a reply count or reply action.
- `thread-context` shows the root message and channel name.
- `thread-replies` shows replies in order.
- `thread-reply-send` appends a local reply.
- `thread-close` closes the panel.
- `thread-responsive` remains usable at narrower widths.

## How to get to it (user POV)

- Choose a reply count under a message.
- Hover a message and choose `Reply in thread`.
- Use the reply composer at the bottom of the thread panel.
- Choose the close button to dismiss the panel.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- At least one fixture message has replies.

- **Open proof.** Choose the reply count. The `Thread` heading, root message, and existing replies appear.
- **Reply proof.** Fill `Reply…` and press Enter. The reply appears once in the thread and the input clears.
- **Close proof.** Choose `Close thread`. The panel disappears.
- **Responsive proof.** At `900x800`, the thread remains readable and the reply composer stays inside the viewport.

## Gotchas

- The root message appearing in both timeline and thread panel is expected.
- Do not add ticket/subscription metadata or persistent keyboard instructions to the thread surface.
- Follow/unread thread behavior is out of scope unless explicitly requested.
