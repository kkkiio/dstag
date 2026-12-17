CREATE TABLE memory_wiki_files (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel_id, name),
    CHECK (char_length(name) BETWEEN 1 AND 255),
    CHECK (char_length(content) > 0)
);

CREATE INDEX memory_wiki_files_channel_idx
    ON memory_wiki_files (channel_id, updated_at DESC);
