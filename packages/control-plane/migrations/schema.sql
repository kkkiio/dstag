CREATE TABLE IF NOT EXISTS channels (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    alias VARCHAR(255) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agents (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    role VARCHAR(32) NOT NULL
        CHECK (role IN ('router', 'worker', 'watchdog')),
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT agents_id_channel_unique UNIQUE (id, channel_id)
);

CREATE INDEX IF NOT EXISTS agents_channel_role_idx
    ON agents(channel_id, role);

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

CREATE TABLE IF NOT EXISTS threads (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id BIGINT NOT NULL REFERENCES sources(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    external_key VARCHAR(512) NOT NULL,
    summary TEXT,
    status VARCHAR(32) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'muted', 'closed')),
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_trigger_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT threads_source_external_key_unique UNIQUE (source_id, external_key)
);

CREATE TABLE IF NOT EXISTS filter_policies (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id BIGINT NOT NULL REFERENCES sources(id),
    condition VARCHAR(64) NOT NULL,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    skip_record BOOLEAN NOT NULL DEFAULT FALSE,
    priority INTEGER NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS filter_policies_source_active_idx
    ON filter_policies(source_id, priority)
    WHERE is_active;

CREATE TABLE IF NOT EXISTS triggers (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id BIGINT NOT NULL REFERENCES sources(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    actor VARCHAR(255),
    is_human BOOLEAN NOT NULL DEFAULT FALSE,
    addressed VARCHAR(32) CHECK (addressed IS NULL OR addressed IN ('mention', 'direct')),
    occurred_at TIMESTAMPTZ NOT NULL,
    content_snapshot TEXT NOT NULL,
    preview TEXT,
    url TEXT,
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS triggers_source_occurred_at_idx
    ON triggers(source_id, occurred_at);

CREATE TABLE IF NOT EXISTS trigger_threads (
    trigger_id BIGINT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
    thread_id BIGINT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (trigger_id, thread_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS trigger_threads_one_primary_per_trigger
    ON trigger_threads(trigger_id)
    WHERE is_primary;

CREATE INDEX IF NOT EXISTS trigger_threads_thread_idx
    ON trigger_threads(thread_id);

CREATE TABLE IF NOT EXISTS agent_sessions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    agent_id BIGINT NOT NULL,
    channel_id BIGINT NOT NULL,
    parent_session_id BIGINT REFERENCES agent_sessions(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    status VARCHAR(32) NOT NULL DEFAULT 'idle'
        CHECK (status IN ('idle', 'running', 'waiting', 'ended', 'failed')),
    summary TEXT,
    state_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ,
    CONSTRAINT agent_sessions_agent_fk
        FOREIGN KEY (agent_id, channel_id)
        REFERENCES agents(id, channel_id)
);

CREATE INDEX IF NOT EXISTS agent_sessions_agent_status_idx
    ON agent_sessions(agent_id, status);

CREATE INDEX IF NOT EXISTS agent_sessions_channel_status_idx
    ON agent_sessions(channel_id, status);

CREATE INDEX IF NOT EXISTS agent_sessions_parent_idx
    ON agent_sessions(parent_session_id);

CREATE TABLE IF NOT EXISTS evals (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    thread_id BIGINT NOT NULL REFERENCES threads(id),
    router_session_id BIGINT REFERENCES agent_sessions(id),
    primary_trigger_id BIGINT REFERENCES triggers(id),
    strength VARCHAR(32) NOT NULL
        CHECK (strength IN ('explicit', 'inferred')),
    status VARCHAR(32) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'decided', 'expired', 'cancelled')),
    actor VARCHAR(255),
    basis JSONB NOT NULL DEFAULT '{}'::jsonb,
    policy_version VARCHAR(255) NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    delivered_at TIMESTAMPTZ,
    deadline TIMESTAMPTZ,
    completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS evals_one_active_per_thread
    ON evals(thread_id)
    WHERE status = 'active';

CREATE TABLE IF NOT EXISTS eval_triggers (
    eval_id BIGINT NOT NULL REFERENCES evals(id) ON DELETE CASCADE,
    trigger_id BIGINT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (eval_id, trigger_id)
);

CREATE INDEX IF NOT EXISTS eval_triggers_trigger_idx
    ON eval_triggers(trigger_id);

CREATE TABLE IF NOT EXISTS decisions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    eval_id BIGINT NOT NULL UNIQUE REFERENCES evals(id),
    thread_id BIGINT NOT NULL REFERENCES threads(id),
    kind VARCHAR(32) NOT NULL
        CHECK (kind IN ('accept', 'reopen', 'stop', 'ignore', 'unavailable')),
    strength VARCHAR(32) NOT NULL
        CHECK (strength IN ('explicit', 'inferred')),
    policy_version VARCHAR(255) NOT NULL,
    reason JSONB NOT NULL DEFAULT '[]'::jsonb,
    audit JSONB NOT NULL DEFAULT '{}'::jsonb,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS decisions_thread_idx
    ON decisions(thread_id, decided_at);

CREATE TABLE IF NOT EXISTS mandates (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    decision_id BIGINT NOT NULL UNIQUE REFERENCES decisions(id),
    policy_version VARCHAR(255) NOT NULL,
    strength VARCHAR(32) NOT NULL
        CHECK (strength IN ('explicit', 'inferred')),
    scope TEXT NOT NULL,
    actor VARCHAR(255),
    basis JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tickets (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    decision_id BIGINT NOT NULL UNIQUE REFERENCES decisions(id),
    mandate_id BIGINT NOT NULL UNIQUE REFERENCES mandates(id),
    origin_thread_id BIGINT NOT NULL REFERENCES threads(id),
    origin_trigger_id BIGINT REFERENCES triggers(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    title VARCHAR(512) NOT NULL,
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

CREATE TABLE IF NOT EXISTS thread_subscriptions (
    thread_id BIGINT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    is_context BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dropped_at TIMESTAMPTZ,
    drop_reason TEXT,
    PRIMARY KEY (thread_id, ticket_id)
);

CREATE INDEX IF NOT EXISTS thread_subscriptions_ticket_idx
    ON thread_subscriptions(ticket_id);

CREATE TABLE IF NOT EXISTS assignments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id),
    agent_session_id BIGINT REFERENCES agent_sessions(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    state VARCHAR(32) NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'running', 'ended')),
    report_state VARCHAR(32)
        CHECK (report_state IS NULL OR report_state IN ('progress', 'waiting', 'ready', 'blocked', 'failed', 'dropped')),
    report_summary TEXT,
    reported_at TIMESTAMPTZ,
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

CREATE INDEX IF NOT EXISTS assignments_session_idx
    ON assignments(agent_session_id);

CREATE TABLE IF NOT EXISTS inputs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id),
    kind VARCHAR(32) NOT NULL
        CHECK (kind IN ('trigger', 'policy_changed', 'reopen', 'resumed', 'text', 'note')),
    trigger_id BIGINT REFERENCES triggers(id),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    note TEXT,
    is_human BOOLEAN NOT NULL DEFAULT FALSE,
    is_context BOOLEAN NOT NULL DEFAULT FALSE,
    delivered_to_assignment_id BIGINT REFERENCES assignments(id),
    delivered_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT inputs_trigger_reference_required
        CHECK (kind NOT IN ('trigger', 'resumed') OR trigger_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS inputs_ticket_undelivered_idx
    ON inputs(ticket_id, created_at)
    WHERE delivered_at IS NULL;

CREATE INDEX IF NOT EXISTS inputs_trigger_idx
    ON inputs(trigger_id);

CREATE TABLE IF NOT EXISTS session_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id BIGINT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    entry_id VARCHAR(255) NOT NULL,
    parent_entry_id VARCHAR(255),
    entry_type VARCHAR(32) NOT NULL
        CHECK (entry_type IN (
            'message',
            'thinking_level_change',
            'model_change',
            'usage',
            'compaction',
            'branch_summary',
            'custom',
            'custom_message',
            'context_edit',
            'label',
            'session_info'
        )),
    custom_type VARCHAR(255),
    role VARCHAR(64),
    content TEXT,
    raw_data JSONB NOT NULL,
    truncated BOOLEAN NOT NULL DEFAULT FALSE,
    truncation JSONB,
    entry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT session_logs_session_sequence_unique UNIQUE (session_id, sequence),
    CONSTRAINT session_logs_session_entry_unique UNIQUE (session_id, entry_id),
    CONSTRAINT session_logs_custom_type_alignment CHECK (
        (entry_type IN ('custom', 'custom_message') AND custom_type IS NOT NULL)
        OR (entry_type NOT IN ('custom', 'custom_message') AND custom_type IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS session_logs_session_entry_at_idx
    ON session_logs(session_id, entry_at);

CREATE INDEX IF NOT EXISTS session_logs_entry_type_idx
    ON session_logs(entry_type, custom_type);

CREATE INDEX IF NOT EXISTS session_logs_content_fts_idx
    ON session_logs USING GIN (to_tsvector('english', COALESCE(content, '')));

CREATE OR REPLACE VIEW session_log_session_summaries AS
SELECT
    s.id AS session_id,
    s.agent_id,
    s.channel_id,
    a.alias AS agent_alias,
    s.alias AS session_alias,
    a.role,
    s.status,
    s.summary,
    s.created_at,
    s.updated_at,
    s.ended_at,
    COUNT(l.id)::integer AS entry_count,
    MIN(l.entry_at) AS first_entry_at,
    MAX(l.entry_at) AS last_entry_at,
    COALESCE(MAX(l.entry_at), s.updated_at) AS activity_at,
    latest.content AS latest_content,
    latest.truncated AS latest_truncated
FROM agent_sessions s
JOIN agents a ON a.id = s.agent_id
LEFT JOIN session_logs l ON l.session_id = s.id
LEFT JOIN LATERAL (
    SELECT sl.content, sl.truncated
    FROM session_logs sl
    WHERE sl.session_id = s.id
      AND sl.content IS NOT NULL
    ORDER BY sl.sequence DESC
    LIMIT 1
) latest ON TRUE
GROUP BY
    s.id,
    s.agent_id,
    s.channel_id,
    a.alias,
    s.alias,
    a.role,
    s.status,
    s.summary,
    s.created_at,
    s.updated_at,
    s.ended_at,
    latest.content,
    latest.truncated;

CREATE TABLE IF NOT EXISTS outbox_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    thread_id BIGINT NOT NULL REFERENCES threads(id),
    ticket_id BIGINT REFERENCES tickets(id),
    agent_session_id BIGINT REFERENCES agent_sessions(id),
    in_reply_to_trigger_id BIGINT REFERENCES triggers(id),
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