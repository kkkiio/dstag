# Search

Search lets a user filter relevant messages in the current conversation and distinguish matches from an empty result set.

## Sub-features

- `search-input` is available from the channel header on desktop widths.
- `search-match` keeps matching threads visible.
- `search-empty` shows a clear empty state.
- `search-clear` restores the normal timeline.

## How to get to it (user POV)

- Click the search input in the channel header.
- Type a query.
- Clear the query to return to the normal timeline.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- `#general` contains known message text.

- **Match proof.** Enter a word present in the active channel. Matching threads remain visible.
- **Empty proof.** Enter `volcano`. A clear no-results state appears.
- **Clear proof.** Clear the input. The normal timeline returns.

## Gotchas

- Do not describe simple local filtering as full Slack search.
- Workspace-wide search, keyboard shortcuts, modifiers, and result highlighting are out of scope unless explicitly requested.
- Hidden domain ids should not be search targets.
