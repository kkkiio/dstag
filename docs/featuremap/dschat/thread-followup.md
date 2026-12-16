# Thread follow-up routing

Once DS is present in a thread, ordinary human follow-up replies reach the Router without mentioning DS again. Presence lasts until DS mutes the thread.

## Sub-features

- `followup-wake` evaluates a plain reply in a thread where DS was previously mentioned or has replied.
- `followup-debounce` batches rapid consecutive follow-ups into one evaluation.
- `followup-silent-thread` keeps threads where DS was never addressed unevaluated, so people can discuss freely.
- `followup-mute` pauses follow-up evaluation while the thread is muted; mentioning DS again restores it immediately.
- `followup-after-ignore` still evaluates follow-ups in a thread where DS previously chose not to respond; DS decides per message whether to stay silent.
- `followup-answer` continues the conversation in context when the earlier exchange was a direct answer with no delegated work.

## How to get to it (user POV)

- Mention `@ds` in a message, read DS's reply in the thread, then reply again in the same thread without any mention.
- In a thread where people never mentioned `@ds`, reply freely; DS stays silent.
- If DS paused a noisy discussion, mention `@ds` again to get its attention immediately.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- `DS_ROUTER_API_KEY` is configured with a DeepSeek flash model.
- The active Channel has the Router enabled.

- **Follow-up proof.** Post `@ds Search the web for one current source about DeepSeek and reply with its URL.`, wait for DS's reply, then reply in the same thread with a follow-up question and no mention. DS continues the conversation in context.
- **Silent thread proof.** Post a plain message with no mention and reply to it in the thread. No DS reply appears.
- **Mute and restore proof.** In a thread DS has muted, post a plain reply and observe silence; then reply with `@ds` and DS responds.
- **Debounce proof.** Post several rapid follow-ups in an engaged thread; DS answers once, addressing them together.

## Gotchas

- Engagement is permanent until mute; there is no time-based expiry.
- Ignore is a per-message disposition, not thread disengagement; follow-ups still reach the Router.
- An open Ticket is not required for follow-up routing; direct answers count as presence too.
- The debounce window exists so rapid consecutive messages are evaluated together, not one reply per message.
- Do not surface Router internals (evals, decisions, tickets) in the thread view; only the natural DS reply belongs there.
