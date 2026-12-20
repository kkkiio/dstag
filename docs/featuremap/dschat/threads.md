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

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Open.** `control-dstag chat send --text "Release window"` → `control-dstag chat thread --text "Release window"`. The Thread heading and original post appear together.
- **Reply.** `control-dstag chat reply --text "Friday at noon"` → `control-dstag browser wait --thread --text "Friday at noon" --exact`. The reply appears and the composer clears.
- **Reopen.** `control-dstag browser click --role button --name "Close thread"` → `control-dstag browser reload` → `control-dstag browser click --role button --name "1 reply"` → `control-dstag browser wait --thread --text "Friday at noon"`. The reply count opens the same conversation after reload.
- **Expand.** `control-dstag browser viewport --value 900x800` → `control-dstag browser click --role button --name "Expand thread"` → `control-dstag browser click --role button --name "Restore split view"`. The split view returns. Focus the Thread width separator and use arrow keys to resize.
- **Narrow view.** `control-dstag browser fill --placeholder "Reply in thread" --value "Hold"` → `control-dstag browser viewport --value 390x740` → `control-dstag browser snapshot`. The thread fills the screen and keeps the draft. Use `control-dstag browser click --role button --name 'Close thread'` to return.

## Gotchas

- The root appears twice in split view. Use `--thread` to scope checks.
- See [DS participation](agent-participation.md) for assistant replies and [receipts](agent-progress.md) for details.
