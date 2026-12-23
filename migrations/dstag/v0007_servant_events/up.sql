DROP TABLE IF EXISTS router_notices CASCADE;
DROP TABLE IF EXISTS trigger_dispositions CASCADE;
DROP TABLE IF EXISTS inputs CASCADE;
DROP TABLE IF EXISTS thread_subscriptions CASCADE;
DROP TABLE IF EXISTS outbox_messages CASCADE;
DROP TABLE IF EXISTS decision_triggers CASCADE;
DROP TABLE IF EXISTS decisions CASCADE;
DROP TABLE IF EXISTS eval_triggers CASCADE;
DROP TABLE IF EXISTS evals CASCADE;
DROP TABLE IF EXISTS ticket_events CASCADE;
DROP TABLE IF EXISTS assignments CASCADE;
DROP TABLE IF EXISTS tickets CASCADE;
DROP TABLE IF EXISTS trigger_threads CASCADE;
DROP TABLE IF EXISTS triggers CASCADE;
DROP TABLE IF EXISTS mandates CASCADE;
DROP TABLE IF EXISTS filter_policies CASCADE;
DROP TABLE IF EXISTS session_entries CASCADE;
DROP TABLE IF EXISTS agent_sessions CASCADE;

DO $$ BEGIN
    ALTER TABLE threads RENAME COLUMN last_trigger_at TO last_event_at;
EXCEPTION WHEN undefined_column THEN NULL;
END $$;

UPDATE channels SET config = (
    config
    - 'router_enabled' - 'router_prompt'
    || CASE WHEN config ? 'router_enabled' AND NOT config ? 'servant_enabled'
            THEN jsonb_build_object('servant_enabled', config->'router_enabled')
            ELSE '{}'::jsonb END
    || CASE WHEN config ? 'router_prompt' AND NOT config ? 'servant_prompt'
            THEN jsonb_build_object('servant_prompt', config->'router_prompt')
            ELSE '{}'::jsonb END
) WHERE config ? 'router_enabled' OR config ? 'router_prompt';

CREATE TABLE events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    thread_id BIGINT NOT NULL REFERENCES threads(id),
    kind TEXT NOT NULL CHECK (kind IN ('source_event','worker_response','worker_failed')),
    source_id BIGINT REFERENCES sources(id),
    assignment_id BIGINT,
    request_event_id BIGINT REFERENCES events(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    actor VARCHAR(255),
    is_human BOOLEAN NOT NULL DEFAULT FALSE,
    addressed VARCHAR(32) CHECK (addressed IS NULL OR addressed IN ('mention','direct')),
    occurred_at TIMESTAMPTZ NOT NULL,
    content_snapshot TEXT NOT NULL,
    preview TEXT,
    url TEXT,
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (kind='source_event' AND source_id IS NOT NULL AND assignment_id IS NULL AND request_event_id IS NULL)
        OR (kind IN ('worker_response','worker_failed') AND source_id IS NULL AND assignment_id IS NOT NULL
            AND request_event_id IS NOT NULL AND NOT is_human AND addressed IS NULL)
    )
);

CREATE INDEX events_thread_id_idx ON events(thread_id, id);
CREATE INDEX events_channel_id_idx ON events(channel_id, id);

CREATE TABLE servant_offsets (
    thread_id BIGINT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    last_event_id BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE tickets (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    origin_event_id BIGINT NOT NULL UNIQUE REFERENCES events(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    title VARCHAR(512) NOT NULL,
    brief TEXT NOT NULL DEFAULT '',
    status VARCHAR(32) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'ended')),
    attention JSONB,
    ended_at TIMESTAMPTZ,
    ended_by VARCHAR(32) CHECK (ended_by IS NULL OR ended_by IN ('executor', 'human')),
    outcome VARCHAR(32) CHECK (outcome IS NULL OR outcome IN ('completed', 'merged', 'closed', 'dropped', 'stopped')),
    end_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX tickets_open_idx ON tickets(channel_id, updated_at) WHERE status = 'open';
CREATE INDEX tickets_channel_page_idx ON tickets(channel_id, id DESC);

CREATE TABLE agent_sessions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    role VARCHAR(32) NOT NULL CHECK (role IN ('servant', 'worker')),
    status VARCHAR(32) NOT NULL DEFAULT 'idle'
        CHECK (status IN ('idle', 'running', 'waiting', 'ended', 'failed')),
    summary TEXT,
    state_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX agent_sessions_one_active_servant_per_channel
    ON agent_sessions(channel_id)
    WHERE role = 'servant' AND status IN ('idle', 'running', 'waiting');

CREATE INDEX agent_sessions_channel_role_status_idx ON agent_sessions(channel_id, role, status);
CREATE INDEX agent_sessions_channel_status_idx ON agent_sessions(channel_id, status);

CREATE TABLE assignments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id),
    agent_session_id BIGINT REFERENCES agent_sessions(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    state VARCHAR(32) NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'running', 'ended')),
    worker_name TEXT NOT NULL,
    worker_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    delivery_error TEXT,
    delivery_failed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    idle_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    ended_reason TEXT
);

CREATE UNIQUE INDEX assignments_one_active_per_ticket
    ON assignments(ticket_id)
    WHERE state IN ('pending', 'running');

CREATE INDEX assignments_session_idx ON assignments(agent_session_id);
CREATE INDEX assignments_ticket_history_idx ON assignments(ticket_id, id DESC);

ALTER TABLE events ADD CONSTRAINT events_assignment_fk
    FOREIGN KEY (assignment_id) REFERENCES assignments(id);

CREATE INDEX events_assignment_history ON events(assignment_id, id DESC)
    WHERE assignment_id IS NOT NULL;

CREATE TABLE ticket_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    event_id BIGINT NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
    processed_by_assignment_id BIGINT REFERENCES assignments(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ticket_events_pending_idx
    ON ticket_events(ticket_id)
    WHERE processed_by_assignment_id IS NULL;

CREATE TABLE outbox_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    thread_id BIGINT NOT NULL REFERENCES threads(id),
    ticket_id BIGINT REFERENCES tickets(id),
    agent_session_id BIGINT REFERENCES agent_sessions(id),
    in_reply_to_event_id BIGINT REFERENCES events(id),
    kind VARCHAR(32) NOT NULL DEFAULT 'reply'
        CHECK (kind IN ('acknowledgement', 'reply', 'notice')),
    content TEXT NOT NULL,
    target JSONB NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'dropped')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    dropped_at TIMESTAMPTZ
);

CREATE INDEX outbox_messages_pending_idx
    ON outbox_messages(created_at)
    WHERE status IN ('pending', 'failed');

CREATE INDEX outbox_messages_thread_idx ON outbox_messages(thread_id, created_at);
CREATE UNIQUE INDEX outbox_messages_event_kind_unique
    ON outbox_messages(in_reply_to_event_id, kind)
    WHERE in_reply_to_event_id IS NOT NULL;

CREATE TABLE session_entries (
    session_id BIGINT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    seq BIGINT GENERATED ALWAYS AS IDENTITY,
    entry_id TEXT NOT NULL,
    entry_data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (session_id, seq),
    UNIQUE (session_id, entry_id),
    CHECK (jsonb_typeof(entry_data) = 'object'),
    CHECK ((entry_data->'id' = to_jsonb(entry_id)) IS TRUE),
    CHECK ((jsonb_typeof(entry_data->'type') = 'string') IS TRUE)
);
