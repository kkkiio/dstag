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
    description TEXT NOT NULL,
    snapshot JSONB NOT NULL DEFAULT '{}',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (channel_id, worker_name)
);

ALTER TABLE channel_worker_grants ALTER COLUMN description SET DEFAULT '';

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
