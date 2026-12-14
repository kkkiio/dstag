DO $$
BEGIN
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='assignments' AND column_name='worker_type') THEN
        ALTER TABLE assignments RENAME COLUMN worker_type TO worker_id;
        ALTER TABLE assignments DROP CONSTRAINT IF EXISTS assignments_worker_type_check;
    END IF;
END $$;

ALTER TABLE assignments ALTER COLUMN worker_id DROP DEFAULT;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS worker_snapshot JSONB NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS channel_worker_grants (
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    worker_id TEXT NOT NULL,
    description TEXT NOT NULL,
    snapshot JSONB NOT NULL DEFAULT '{}',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (channel_id, worker_id)
);

CREATE OR REPLACE VIEW channel_workers AS
SELECT c.id AS channel_id,
       ARRAY(SELECT worker_id FROM channel_worker_grants WHERE channel_id=c.id AND enabled ORDER BY worker_id) AS enabled,
       COALESCE((SELECT jsonb_object_agg(worker_id,description) FROM channel_worker_grants WHERE channel_id=c.id AND enabled),'{}') AS descriptions
FROM channels c;
