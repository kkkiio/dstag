# Channel Wiki

Members can read agent-maintained notes for a Channel when the owner exposes Wiki.

## Sub-features

- `wiki-visibility` shows or hides Wiki.
- `wiki-read` opens a saved Markdown note.
- `wiki-empty` distinguishes an empty index from a hidden tab.

## How to get to it (user POV)

- Open Channel settings and enable Wiki under General.
- Return to the Channel, select Wiki and open a file.

## Driving it with control-dstag

Preconditions:

- Start with `control-dstag launch --fixture wiki`. Alice owns #general and a saved file named redirect.md exists.

- **Default.** `control-dstag browser count --role button --name Wiki --expect 0`. The tab is hidden.
- **Enable.** `control-dstag browser click --role button --name 'Open #general settings'` → `control-dstag browser check --role checkbox --name Wiki` → `control-dstag browser click --role button --name 'Back to #general'` → `control-dstag browser click --role button --name Wiki` → `control-dstag browser wait --role button --name redirect.md`. The index lists the file.
- **Read.** `control-dstag browser click --role button --name redirect.md` → `control-dstag browser wait --text "The redirect lives in web/src/router.ts."` → `control-dstag browser snapshot`. The heading and Read only label are visible.
- **Close.** `control-dstag browser click --role button --name "Close file"` → `control-dstag browser count --role heading --name redirect.md --expect 0`. The index stays visible.

## Gotchas

- The Wiki tab controls visibility. Hiding it does not erase saved files.
- To verify the empty index repeat Enable in a new general fixture. Expect “The index is empty”.
