CREATE TABLE memory_eval_clocks (
    channel_id BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    completed BIGINT NOT NULL
);

CREATE TABLE memory_l1_entries (
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    log_id BIGINT NOT NULL REFERENCES memory_raw_logs(id) ON DELETE CASCADE,
    score DOUBLE PRECISION NOT NULL CHECK (score > 0),
    last_eval_seq BIGINT NOT NULL,
    keywords TEXT[] NOT NULL,
    snippet TEXT,
    PRIMARY KEY (channel_id, log_id)
);

CREATE INDEX memory_l1_rank ON memory_l1_entries
    (channel_id, (ln(score) + last_eval_seq * (ln(2::float8) / 10)) DESC, last_eval_seq DESC, log_id);
