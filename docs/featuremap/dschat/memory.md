# Remembering prior Channel conversations

DS can use earlier Channel discussions when a new request refers to a previous decision.

## Sub-features

- `recall-across-threads` brings an earlier decision into a new conversation.
- `recall-correction` uses a later correction when the original decision is superseded.

## How to get to it (user POV)

- Mention DS with a fact, then ask about it from a different thread in the same Channel.
- Reply in the thread to correct the earlier fact.

## Driving it with control-dstag

Preconditions:

- Use `control-dstag launch --mode servant` with a dedicated DS_SERVANT_API_KEY. Live prompts can incur charges. Use synthetic data and a fresh run.

- **Give a fact.** `control-dstag agent prompt --text "For this Channel the release codename is Citrine. Please acknowledge."` → `control-dstag browser wait --thread --text APP --timeout 110000` → `control-dstag browser snapshot`. Confirm DS acknowledged the name. Keep the original conversation available.
- **Change topic.** `control-dstag browser click --role button --name "Close thread"` → `control-dstag chat send --text "The design review moved to Thursday."`. The new topic is visible in the timeline.
- **Ask in a new thread.** `control-dstag agent prompt --text "What release codename did I give you earlier in this Channel? Quote the original message."` → `control-dstag browser wait --thread --text Citrine --timeout 110000` → `control-dstag browser snapshot`. Compare the answer with the first post. The question itself must not include the answer.
- **Correct the record.** `control-dstag chat reply --text "The name changed to Amber. Which release name is current?"` → `control-dstag browser snapshot`. Check the next DS reply for Amber and distinguish it from your own message.

## Gotchas

- A short exchange checks conversational recall. A long-history comparison needs the [recall benchmark](https://github.com/kkkiio/dstag/issues/28).
- The deterministic reviewer echoes tasks and cannot establish recall. Treat an unsupported answer as a miss.
