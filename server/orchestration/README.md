# Servant and Events

Events are immutable facts in a Thread. Servant reads each Thread from its row in `servant_offsets`, handles the next batch of Events, and commits the new offset with the batch's effects.

## Consumption

- Intake appends Events with an Event key that makes Source retries idempotent.
- Waking Servant happens through an at-most-once task (`max_attempts=1`). Explicit mentions and Worker reports wake immediately; ordinary follow-ups use a short `run_after` debounce. Muted Threads skip unaddressed Events until their mute window ends.
- Servant acts on Events with direct tools:
  - `create_ticket` creates a Ticket and its first Assignment for Workers.
  - `attach_event` links a follow-up Event to an open Ticket for its Worker.
  - `reply` queues an OutboxMessage in the Thread.
  - `stop_ticket` ends a Ticket at a person's request.
  - `mute_thread` stops future ordinary wakeups on the Thread for a bounded time.
  - Events without an action are acknowledged with the batch.
- Effects are idempotent per Event: `tickets.origin_event_id` is unique and Outbox replies are unique per Event and kind.
- `begin_batch` advances the Thread offset as the durable acknowledgement before Servant runs the agent loop. A failed turn reports its receipts as failed, leaves its at-most-once wakeup task failed with the error recorded, and does not replay the batch; the Source Events remain readable from history.

## Offsets

`servant_offsets` stores one acknowledged `last_event_id` per Thread. Offsets are not stored on Thread or Event rows. `begin_batch` commits the new offset before returning Events to Servant, so task delivery is at most once per acknowledged batch. Worker execution progress is tracked by Assignment state and the Worker report Event it produces.
