CREATE TABLE IF NOT EXISTS file_objects (
    key TEXT PRIMARY KEY,
    hash TEXT NOT NULL,
    size BIGINT NOT NULL CHECK (size >= 0),
    content_type TEXT
);

CREATE TABLE IF NOT EXISTS dschat_attachments (
    id TEXT PRIMARY KEY NOT NULL,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    uploader_id TEXT NOT NULL REFERENCES "user"(id),
    message_id BIGINT REFERENCES dschat_messages(id),
    file_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
    size BIGINT NOT NULL CHECK (size > 0 AND size <= 10485760),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dschat_attachments_message_idx
    ON dschat_attachments(message_id);

CREATE INDEX IF NOT EXISTS dschat_attachments_channel_created_idx
    ON dschat_attachments(channel_id, created_at);

ALTER TABLE dschat_messages DROP CONSTRAINT IF EXISTS dschat_messages_content_check;

ALTER TABLE dschat_messages
    ADD CONSTRAINT dschat_messages_content_check
    CHECK (length(content) <= 16000);
