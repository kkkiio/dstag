# Servant and Events

Events are immutable facts in a Thread. Servant reads each Thread from its row in `servant_offsets`, handles the next batch of Events, and commits the new offset with the batch's effects.

## Consumption

- Intake appends Events with an Event key that makes Source retries idempotent.
- Waking Servant happens through the task queue. Explicit mentions and Worker reports wake immediately; ordinary follow-ups use a short `run_after` debounce. Muted Threads skip unaddressed Events until their mute window ends.
- Servant acts on each Event with `servant_route`:
  - `create_ticket` creates a Ticket and its first Assignment for Workers.
  - `reply` queues an OutboxMessage in the Thread.
  - `ignore` skips the Event.
  - `stop` ends a Ticket at a person's request.
  - `mute` stops future ordinary wakeups on the Thread for a bounded time.
- Effects are idempotent per Event: `tickets.origin_event_id` is unique and Outbox replies are unique per Event and kind.
- A failed Servant turn leaves the offset unchanged so the task retry replays the same batch.

## Offsets

`servant_offsets` stores one `last_event_id` per Thread. Offsets are not stored on Thread or Event rows. Worker execution progress is tracked by Assignment state and the Worker report Event it produces.
