# Search

Search lets a user find relevant messages in the current conversation and distinguish matches from an empty result set.

## Sub-features

- `search-input` is available from the channel header.
- `search-match` finds matching messages or conversations.
- `search-empty` shows a clear empty state.
- `search-clear` restores the normal timeline.
- `search-open-result` opens or anchors the matching conversation when results are shown as a list.

## How to get to it (user POV)

- Click the search input in the channel header.
- Type a query.
- Clear the query to return to the normal timeline.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- `#general` contains known fixture text.

- **Match proof.** Enter a word present in the fixture. Matching content remains visible or appears in a result list.
- **Empty proof.** Enter `volcano`. A clear no-results state appears.
- **Clear proof.** Clear the input. The normal timeline returns.
- **Result proof.** If a result list exists, choosing a result opens or anchors the matching conversation.

## Gotchas

- Do not describe simple local filtering as full Slack search.
- Workspace-wide search, keyboard shortcuts, modifiers, and result highlighting are out of scope unless explicitly requested.
- Hidden domain ids should not be the primary search match surface.
