CREATE TABLE IF NOT EXISTS dschat_message_progress (
    message_id BIGINT PRIMARY KEY REFERENCES dschat_messages(id),
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    typing BOOLEAN NOT NULL DEFAULT FALSE,
    state TEXT CHECK (state IN ('forwarded', 'complete', 'failed', 'stopped', 'no_reply')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dschat_message_progress_channel_typing_idx
    ON dschat_message_progress(channel_id)
    WHERE typing;

CREATE INDEX IF NOT EXISTS dschat_message_reactions_agent_eyes_idx
    ON dschat_message_reactions(message_id)
    WHERE actor_type = 'agent' AND emoji = '👀';
