CREATE TABLE IF NOT EXISTS channels (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    alias VARCHAR(255) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sources (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    type VARCHAR(64) NOT NULL,
    name VARCHAR(255) NOT NULL,
    external_url TEXT,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    read_position JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS sources_one_default_per_channel
    ON sources(channel_id)
    WHERE is_default;

CREATE UNIQUE INDEX IF NOT EXISTS sources_one_dschat_per_channel
    ON sources(channel_id) WHERE type = 'dschat';

CREATE TABLE IF NOT EXISTS threads (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id BIGINT NOT NULL REFERENCES sources(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    external_key VARCHAR(512) NOT NULL,
    summary TEXT,
    status VARCHAR(32) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'closed')),
    muted_until TIMESTAMPTZ,
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_event_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT threads_source_external_key_unique UNIQUE (source_id, external_key)
);

CREATE TABLE IF NOT EXISTS events (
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

CREATE INDEX IF NOT EXISTS events_thread_id_idx ON events(thread_id, id);
CREATE INDEX IF NOT EXISTS events_channel_id_idx ON events(channel_id, id);

CREATE TABLE IF NOT EXISTS servant_consumers (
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

CREATE TABLE IF NOT EXISTS servant_attempts (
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

CREATE INDEX IF NOT EXISTS servant_attempts_channel_started_idx
    ON servant_attempts(channel_id, started_at DESC);

CREATE INDEX IF NOT EXISTS servant_attempts_running_idx
    ON servant_attempts(channel_id)
    WHERE status = 'running';

CREATE TABLE IF NOT EXISTS tickets (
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

CREATE INDEX IF NOT EXISTS tickets_open_idx
    ON tickets(channel_id, updated_at)
    WHERE status = 'open';

CREATE INDEX IF NOT EXISTS tickets_channel_page_idx ON tickets(channel_id, id DESC);

CREATE TABLE IF NOT EXISTS agent_sessions (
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

CREATE UNIQUE INDEX IF NOT EXISTS agent_sessions_one_active_servant_per_channel
    ON agent_sessions(channel_id)
    WHERE role = 'servant' AND status IN ('idle', 'running', 'waiting');

CREATE INDEX IF NOT EXISTS agent_sessions_channel_role_status_idx
    ON agent_sessions(channel_id, role, status);

CREATE INDEX IF NOT EXISTS agent_sessions_channel_status_idx
    ON agent_sessions(channel_id, status);

CREATE TABLE IF NOT EXISTS assignments (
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

CREATE UNIQUE INDEX IF NOT EXISTS assignments_one_active_per_ticket
    ON assignments(ticket_id)
    WHERE state IN ('pending', 'running');

CREATE INDEX IF NOT EXISTS assignments_session_idx ON assignments(agent_session_id);
CREATE INDEX IF NOT EXISTS assignments_ticket_history_idx ON assignments(ticket_id, id DESC);

DO $$ BEGIN
    ALTER TABLE events ADD CONSTRAINT events_assignment_fk
        FOREIGN KEY (assignment_id) REFERENCES assignments(id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS events_assignment_history ON events(assignment_id, id DESC)
    WHERE assignment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ticket_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    event_id BIGINT NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
    processed_by_assignment_id BIGINT REFERENCES assignments(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ticket_events_pending_idx
    ON ticket_events(ticket_id)
    WHERE processed_by_assignment_id IS NULL;

CREATE TABLE IF NOT EXISTS outbox_messages (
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

CREATE INDEX IF NOT EXISTS outbox_messages_pending_idx
    ON outbox_messages(created_at)
    WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS outbox_messages_thread_idx
    ON outbox_messages(thread_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS outbox_messages_event_kind_unique
    ON outbox_messages(in_reply_to_event_id, kind)
    WHERE in_reply_to_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS session_entries (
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

CREATE TABLE IF NOT EXISTS channel_worker_grants (
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    worker_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (channel_id, worker_name)
);

CREATE OR REPLACE VIEW channel_workers AS
SELECT c.id AS channel_id,
       ARRAY(SELECT worker_name FROM channel_worker_grants WHERE channel_id=c.id AND enabled ORDER BY worker_name) AS enabled,
       COALESCE((SELECT jsonb_object_agg(worker_name, concat_ws(' — ',
           snapshot->>'type', snapshot->>'environment',
           CASE WHEN snapshot ? 'github' THEN concat('GitHub ', snapshot#>>'{github,owner}', '/',
               snapshot#>>'{github,grant,repositories}', ' ', snapshot#>>'{github,grant,permissions}') END,
           NULLIF(description,'')))
           FROM channel_worker_grants WHERE channel_id=c.id AND enabled),'{}') AS descriptions
FROM channels c;

CREATE TABLE IF NOT EXISTS memory_raw_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    session_key TEXT NOT NULL,
    role VARCHAR(64) NOT NULL CHECK (role IN ('user', 'assistant', 'toolResult')),
    content TEXT NOT NULL,
    content_hash TEXT GENERATED ALWAYS AS (md5(content)) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS memory_raw_logs_channel_idx ON memory_raw_logs (channel_id, created_at);
CREATE INDEX IF NOT EXISTS memory_raw_logs_session_idx ON memory_raw_logs (session_key, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS memory_raw_logs_dedup_idx
    ON memory_raw_logs (channel_id, session_key, content_hash);
CREATE INDEX IF NOT EXISTS memory_raw_logs_search_idx
    ON memory_raw_logs USING paradedb (id, (content::pdb.jieba), channel_id, session_key, created_at);

CREATE TABLE IF NOT EXISTS memory_wiki_files (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel_id, name),
    CHECK (char_length(name) BETWEEN 1 AND 255),
    CHECK (char_length(content) > 0)
);

CREATE INDEX IF NOT EXISTS memory_wiki_files_channel_idx
    ON memory_wiki_files (channel_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS memory_eval_clocks (
    channel_id BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    completed BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_l1_entries (
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    log_id BIGINT NOT NULL REFERENCES memory_raw_logs(id) ON DELETE CASCADE,
    score DOUBLE PRECISION NOT NULL CHECK (score > 0),
    last_eval_seq BIGINT NOT NULL,
    keywords TEXT[] NOT NULL,
    snippet TEXT,
    PRIMARY KEY (channel_id, log_id)
);

CREATE INDEX IF NOT EXISTS memory_l1_rank ON memory_l1_entries
    (channel_id, (ln(score) + last_eval_seq * (ln(2::float8) / 10)) DESC, last_eval_seq DESC, log_id);
