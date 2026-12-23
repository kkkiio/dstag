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
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    kind TEXT NOT NULL CHECK (kind IN ('source_event','worker_response','worker_failed','scheduled')),
    source_id BIGINT REFERENCES sources(id),
    assignment_id BIGINT,
    request_trigger_id BIGINT REFERENCES triggers(id),
    available_at TIMESTAMPTZ,
    CHECK (
        (kind='source_event' AND source_id IS NOT NULL AND assignment_id IS NULL AND request_trigger_id IS NULL)
        OR (kind IN ('worker_response','worker_failed') AND source_id IS NULL AND assignment_id IS NOT NULL
            AND request_trigger_id IS NOT NULL AND NOT is_human AND addressed IS NULL)
        OR (kind='scheduled' AND source_id IS NULL AND assignment_id IS NULL AND NOT is_human AND addressed IS NULL)
    ),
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

CREATE INDEX IF NOT EXISTS triggers_due ON triggers(channel_id, available_at, id) WHERE available_at IS NOT NULL;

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
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    alias VARCHAR(255) NOT NULL UNIQUE,
    role VARCHAR(32) NOT NULL
        CHECK (role IN ('router', 'worker', 'watchdog')),
    status VARCHAR(32) NOT NULL DEFAULT 'idle'
        CHECK (status IN ('idle', 'running', 'waiting', 'ended', 'failed')),
    summary TEXT,
    state_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_sessions_one_active_router_per_channel
    ON agent_sessions(channel_id)
    WHERE role = 'router' AND status IN ('idle', 'running', 'waiting');

CREATE INDEX IF NOT EXISTS agent_sessions_channel_role_status_idx
    ON agent_sessions(channel_id, role, status);

CREATE INDEX IF NOT EXISTS agent_sessions_channel_status_idx
    ON agent_sessions(channel_id, status);

CREATE TABLE IF NOT EXISTS evals (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    thread_id BIGINT NOT NULL REFERENCES threads(id),
    router_session_id BIGINT NOT NULL REFERENCES agent_sessions(id),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','failed','cancelled')),
    policy_version VARCHAR(255) NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS evals_one_active_per_thread
    ON evals(thread_id) WHERE status='active';

CREATE TABLE IF NOT EXISTS eval_triggers (
    eval_id BIGINT NOT NULL REFERENCES evals(id) ON DELETE CASCADE,
    trigger_id BIGINT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    requeued_at TIMESTAMPTZ,
    PRIMARY KEY (eval_id, trigger_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS eval_triggers_claimed
    ON eval_triggers(trigger_id) WHERE requeued_at IS NULL;

CREATE TABLE IF NOT EXISTS decisions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    eval_id BIGINT NOT NULL REFERENCES evals(id),
    primary_trigger_id BIGINT NOT NULL UNIQUE,
    thread_id BIGINT REFERENCES threads(id),
    FOREIGN KEY (eval_id,primary_trigger_id) REFERENCES eval_triggers(eval_id,trigger_id),
    kind VARCHAR(32) NOT NULL
        CHECK (kind IN ('accept', 'attach', 'mute', 'stop', 'ignore', 'reply', 'unavailable')),
    strength VARCHAR(32) NOT NULL
        CHECK (strength IN ('explicit', 'inferred')),
    policy_version VARCHAR(255) NOT NULL,
    reason JSONB NOT NULL DEFAULT '[]'::jsonb,
    audit JSONB NOT NULL DEFAULT '{}'::jsonb,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS decisions_thread_idx
    ON decisions(thread_id, decided_at);

CREATE TABLE IF NOT EXISTS decision_triggers (
    decision_id BIGINT NOT NULL REFERENCES decisions(id),
    trigger_id BIGINT NOT NULL REFERENCES triggers(id),
    PRIMARY KEY (decision_id,trigger_id)
);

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

CREATE INDEX IF NOT EXISTS tickets_channel_page_idx ON tickets(channel_id, id DESC);

CREATE TABLE IF NOT EXISTS thread_subscriptions (
    thread_id BIGINT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    kind VARCHAR(32) NOT NULL DEFAULT 'attached'
        CHECK (kind IN ('origin', 'attached', 'context')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dropped_at TIMESTAMPTZ,
    drop_reason TEXT,
    PRIMARY KEY (thread_id, ticket_id),
    CONSTRAINT thread_subscriptions_origin_protected
        CHECK (kind <> 'origin' OR dropped_at IS NULL)
);

CREATE INDEX IF NOT EXISTS thread_subscriptions_ticket_idx
    ON thread_subscriptions(ticket_id);

CREATE UNIQUE INDEX IF NOT EXISTS thread_subscriptions_one_origin
    ON thread_subscriptions(ticket_id) WHERE kind = 'origin';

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

CREATE INDEX IF NOT EXISTS assignments_session_idx
    ON assignments(agent_session_id);

CREATE INDEX IF NOT EXISTS assignments_ticket_history_idx ON assignments(ticket_id, id DESC);

DO $$ BEGIN
    ALTER TABLE triggers ADD CONSTRAINT triggers_assignment_fk
        FOREIGN KEY (assignment_id) REFERENCES assignments(id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS triggers_assignment_history ON triggers(assignment_id,id DESC)
    WHERE assignment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS inputs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id),
    decision_id BIGINT REFERENCES decisions(id),
    failed_at TIMESTAMPTZ,
    claimed_at TIMESTAMPTZ,
    claimed_by_assignment_id BIGINT REFERENCES assignments(id),
    acted_at TIMESTAMPTZ,
    outcome TEXT,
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
    WHERE delivered_at IS NULL AND failed_at IS NULL;

CREATE INDEX IF NOT EXISTS inputs_trigger_idx
    ON inputs(trigger_id);

CREATE UNIQUE INDEX IF NOT EXISTS inputs_ticket_trigger_unique
    ON inputs(ticket_id, trigger_id) WHERE trigger_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS trigger_dispositions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trigger_id BIGINT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    subscription_kind VARCHAR(32) NOT NULL
        CHECK (subscription_kind IN ('origin', 'attached', 'context')),
    input_id BIGINT REFERENCES inputs(id) ON DELETE SET NULL,
    owned BOOLEAN NOT NULL DEFAULT FALSE,
    handback_reason TEXT,
    handed_back_at TIMESTAMPTZ,
    released_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (trigger_id, ticket_id)
);

CREATE INDEX IF NOT EXISTS trigger_dispositions_ticket_idx
    ON trigger_dispositions(ticket_id, created_at);

CREATE INDEX IF NOT EXISTS trigger_dispositions_owner_idx
    ON trigger_dispositions(trigger_id) WHERE owned AND released_at IS NULL;

CREATE TABLE IF NOT EXISTS router_notices (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    trigger_id BIGINT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    handled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (trigger_id, ticket_id)
);

CREATE INDEX IF NOT EXISTS router_notices_pending_idx
    ON router_notices(channel_id, created_at) WHERE handled_at IS NULL;

CREATE TABLE IF NOT EXISTS memory_raw_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    session_key TEXT NOT NULL,
    role VARCHAR(64) NOT NULL CHECK (role IN ('user', 'assistant', 'toolResult')),
    content TEXT NOT NULL,
    content_hash TEXT GENERATED ALWAYS AS (md5(content)) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS memory_raw_logs_channel_idx
    ON memory_raw_logs (channel_id, created_at);

CREATE INDEX IF NOT EXISTS memory_raw_logs_session_idx
    ON memory_raw_logs (session_key, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS memory_raw_logs_dedup_idx
    ON memory_raw_logs (channel_id, session_key, content_hash);

CREATE INDEX IF NOT EXISTS memory_raw_logs_search_idx
    ON memory_raw_logs USING paradedb (id, (content::pdb.jieba), channel_id, session_key, created_at);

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

CREATE TABLE IF NOT EXISTS session_entries (
    session_id BIGINT NOT NULL
        REFERENCES agent_sessions(id) ON DELETE CASCADE,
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
