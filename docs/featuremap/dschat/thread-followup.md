# Thread follow-up routing

Once DS is present in a thread, ordinary human follow-up replies reach the Servant without mentioning DS again. Presence lasts until DS mutes the thread.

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

## Driving it with control-dstag

Preconditions:

- Use `control-dstag launch --mode servant` with a dedicated DS_SERVANT_API_KEY. Live prompts can incur charges. Use synthetic data and a fresh run.

- **Start.** `control-dstag agent prompt --text "Reply with just the code name Marigold."` → `control-dstag browser wait --thread --text Marigold --timeout 110000 --exact`. Check the DS reply separately from the request.
- **Follow up.** `control-dstag chat reply --text "Which flower did you just name? Reply with its first three letters."` → `control-dstag browser snapshot`. Wait for a new DS reply in the same thread and check its first three letters.
- **Silent thread.** `control-dstag browser click --role button --name "Close thread"` → `control-dstag chat send --text "Coffee break"` → `control-dstag chat thread --text "Coffee break"` → `control-dstag chat reply --text "At two"` → `control-dstag browser snapshot`. Both human posts appear together. Record the observation interval for silence.
- **Re-engage.** `control-dstag chat reply --text "@ds what time did we agree?"` → `control-dstag browser wait --thread --text APP --timeout 110000`. Read the response and check the agreed time.

## Gotchas

- Only claim mute coverage if DS actually paused the conversation. An unanswered question alone does not establish mute.
- For the rapid-reply path, send two different follow-ups back to back and inspect the resulting replies together.
