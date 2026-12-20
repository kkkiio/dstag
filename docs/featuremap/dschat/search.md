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

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Seed.** `control-dstag chat send --text "Safari sign-in fails"` → `control-dstag chat send --text "Firefox works"`. Both messages appear in Chat.
- **Match.** `control-dstag browser fill --role searchbox --value safari` → `control-dstag browser press --key Enter` → `control-dstag browser wait --role region --name "Search results"` → `control-dstag browser wait --region "Search results" --text "Safari sign-in fails" --exact`. The matching message is visible. `control-dstag browser count --region 'Search results' --text 'Firefox works' --expect 0` confirms the other message is absent.
- **Empty.** `control-dstag browser fill --role searchbox --value volcano` → `control-dstag browser press --key Enter` → `control-dstag browser wait --region "Search results" --text "No matching messages." --exact`. The empty result appears after submission.
- **Clear.** `control-dstag browser click --role button --name "Close search"` → `control-dstag browser wait --text "Firefox works"`. The Channel timeline returns.

## Gotchas

- Press Enter to submit. In Tickets the searchbox filters Tickets instead.
