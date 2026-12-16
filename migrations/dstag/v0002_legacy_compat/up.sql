DO $$
BEGIN
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='assignments' AND column_name='worker_type') THEN
        ALTER TABLE assignments RENAME COLUMN worker_type TO worker_name;
        ALTER TABLE assignments DROP CONSTRAINT IF EXISTS assignments_worker_type_check;
    END IF;
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='assignments' AND column_name='worker_id') THEN
        ALTER TABLE assignments RENAME COLUMN worker_id TO worker_name;
    END IF;
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='channel_worker_grants' AND column_name='worker_id') THEN
        ALTER TABLE channel_worker_grants RENAME COLUMN worker_id TO worker_name;
        UPDATE channel_worker_grants SET description='';
    END IF;
END $$;

ALTER TABLE assignments ADD COLUMN IF NOT EXISTS worker_name TEXT NOT NULL DEFAULT 'devin_cloud';
ALTER TABLE assignments ALTER COLUMN worker_name DROP DEFAULT;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS worker_snapshot JSONB NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS channel_worker_grants (
    channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    worker_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (channel_id, worker_name)
);

ALTER TABLE channel_worker_grants ALTER COLUMN description SET DEFAULT '';
