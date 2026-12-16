DROP INDEX IF EXISTS evals_one_active_per_channel;

WITH cancelled AS (
    UPDATE evals SET status='cancelled', completed_at=now()
    WHERE status='active'
    RETURNING id
)
UPDATE eval_triggers et SET requeued_at=now()
FROM cancelled c
WHERE et.eval_id=c.id AND et.requeued_at IS NULL
AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.primary_trigger_id=et.trigger_id);

ALTER TABLE evals ADD COLUMN IF NOT EXISTS thread_id BIGINT REFERENCES threads(id);

UPDATE evals e
SET thread_id = first.thread_id
FROM (
    SELECT DISTINCT ON (et.eval_id) et.eval_id, tt.thread_id
    FROM eval_triggers et
    JOIN triggers t ON t.id=et.trigger_id
    JOIN trigger_threads tt ON tt.trigger_id=coalesce(t.request_trigger_id,t.id) AND tt.is_primary
    ORDER BY et.eval_id, et.created_at, et.trigger_id
) first
WHERE e.id=first.eval_id AND e.thread_id IS NULL;

ALTER TABLE evals ALTER COLUMN thread_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS evals_one_active_per_thread
    ON evals(thread_id) WHERE status='active';
