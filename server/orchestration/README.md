# Servant and Events

Events are immutable facts in a Thread. A per-Channel consumer reads the Channel Event stream in order, batches contiguous Events of one Thread, and drives Servant outside the task queue.

## Consumption

- Intake appends Events with an Event key that makes Source retries idempotent.
- Servant consumption is a polling Channel consumer. Each Channel has a cursor (`servant_consumers.last_event_id`) and at most one pending Thread batch.
- A Channel worker coroutine tries a per-Channel advisory lock, so different Channels run in parallel while each Channel stays sequential. Interrupted attempts consume an attempt and are recovered on the next claim.
- Trigger rules run during consumption: explicit mentions, Worker reports, and unmuted follow-ups in Threads with a previous addressed human Event start a batch. Other Events are skipped and advance the Channel cursor.
- A batch contains the trigger Event and following contiguous Events of the same Thread, stopping at a different Thread or the batch limit.
- Servant acts on Events with direct tools:
  - `create_ticket` creates a Ticket and its first Assignment for Workers.
  - `attach_event` links a follow-up Event to an open Ticket for its Worker.
  - `reply` queues an OutboxMessage in the Thread.
  - `stop_ticket` ends a Ticket at a person's request.
  - `mute_thread` stops future ordinary wakeups on the Thread for a bounded time.
  - Events without an action are acknowledged with the batch.
- Effects are idempotent per Event: `tickets.origin_event_id` is unique and Outbox replies are unique per Event and kind.

## Attempts and Offsets

`servant_consumers` stores the Channel cursor and the current Thread batch, including attempt count and `next_attempt_at`. `servant_attempts` records one row per attempt with channel, thread, event range, status, error, and timestamps.

The Channel cursor advances past skipped Events during scanning and past a batch only when it succeeds or is skipped. A failed attempt is recorded as `failed`, waits 1 second after attempt 1 and 5 seconds after attempt 2, then retries the same batch. After the third failed attempt the record becomes `skipped`, the cursor advances past the batch, and the Channel continues. Muted unaddressed Events are skipped and acknowledged without entering the prompt.

`begin_batch` claims the next batch and records its attempt before the agent loop. `finish_batch` commits memory effects, the succeeded attempt, and the cursor advance in one transaction. `fail_batch` records the error and either schedules a retry or skips the batch. Worker execution progress is tracked by Assignment state and the Worker report Event it produces.
