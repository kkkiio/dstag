DROP TABLE IF EXISTS servant_offsets CASCADE;

CREATE TABLE servant_consumers (
    channel_id BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    last_event_id BIGINT NOT NULL DEFAULT 0,
    batch_thread_id BIGINT REFERENCES threads(id),
    batch_first_event_id BIGINT REFERENCES events(id),
    batch_last_event_id BIGINT REFERENCES events(id),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ,
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (batch_thread_id IS NULL AND batch_first_event_id IS NULL
         AND batch_last_event_id IS NULL AND attempts = 0)
        OR
        (batch_thread_id IS NOT NULL AND batch_first_event_id IS NOT NULL
         AND batch_last_event_id IS NOT NULL AND attempts >= 1)
    )
);

CREATE TABLE servant_attempts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    thread_id BIGINT NOT NULL REFERENCES threads(id),
    first_event_id BIGINT NOT NULL REFERENCES events(id),
    last_event_id BIGINT NOT NULL REFERENCES events(id),
    attempt INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
    error TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX servant_attempts_channel_started_idx
    ON servant_attempts(channel_id, started_at DESC);

CREATE INDEX servant_attempts_running_idx
    ON servant_attempts(channel_id)
    WHERE status = 'running';

INSERT INTO servant_consumers(channel_id, last_event_id)
SELECT c.id, COALESCE((SELECT MAX(e.id) FROM events e WHERE e.channel_id = c.id), 0)
FROM channels c
ON CONFLICT(channel_id) DO NOTHING;
