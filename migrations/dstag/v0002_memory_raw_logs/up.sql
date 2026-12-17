DROP TABLE IF EXISTS memory_raw_logs;

CREATE TABLE memory_raw_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    session_key TEXT NOT NULL,
    role VARCHAR(64) NOT NULL CHECK (role IN ('user', 'assistant', 'toolResult')),
    content TEXT NOT NULL,
    content_hash TEXT GENERATED ALWAYS AS (md5(content)) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX memory_raw_logs_channel_idx
    ON memory_raw_logs (channel_id, created_at);

CREATE INDEX memory_raw_logs_session_idx
    ON memory_raw_logs (session_key, created_at);

CREATE UNIQUE INDEX memory_raw_logs_dedup_idx
    ON memory_raw_logs (channel_id, session_key, content_hash);

CREATE INDEX memory_raw_logs_search_idx
    ON memory_raw_logs USING paradedb (id, (content::pdb.jieba), channel_id, session_key, created_at);
