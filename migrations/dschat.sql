CREATE TABLE IF NOT EXISTS dschat_channel_members (
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    role VARCHAR(32) NOT NULL DEFAULT 'member'
        CHECK (role IN ('owner', 'admin', 'member', 'guest')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dropped_at TIMESTAMPTZ,
    PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS dschat_read_states (
    user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    last_read_trigger_id BIGINT REFERENCES triggers(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, channel_id)
);

CREATE TABLE IF NOT EXISTS dschat_drafts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    thread_id BIGINT REFERENCES threads(id),
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dschat_drafts_user_channel_idx
    ON dschat_drafts(user_id, channel_id);
