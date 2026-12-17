CREATE TABLE dschat_tasks_next (
    id TEXT PRIMARY KEY NOT NULL,
    task_name TEXT NOT NULL,
    queue_name TEXT NOT NULL DEFAULT 'default' CHECK (queue_name <> ''),
    status TEXT NOT NULL DEFAULT 'ready',
    args JSONB NOT NULL,
    run_after BIGINT NOT NULL,
    enqueued_at BIGINT NOT NULL,
    started_at BIGINT,
    lease_expires_at BIGINT,
    finished_at BIGINT,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL,
    return_value JSONB,
    errors JSONB NOT NULL DEFAULT '[]',
    worker_ids JSONB NOT NULL DEFAULT '[]',
    CHECK (max_attempts >= 1),
    CHECK (attempts BETWEEN 0 AND max_attempts),
    CHECK ((status = 'running') = (lease_expires_at IS NOT NULL))
);

INSERT INTO dschat_tasks_next (
    id, task_name, queue_name, status, args, run_after, enqueued_at,
    started_at, lease_expires_at, finished_at, attempts, max_attempts,
    return_value, errors, worker_ids
)
SELECT id, task_name, 'chat', status, args, COALESCE(run_after, enqueued_at),
    enqueued_at, started_at,
    CASE WHEN status = 'running' THEN COALESCE(lease_expires_at, 0) ELSE NULL END,
    finished_at, attempts, max_attempts, return_value, errors, worker_ids
FROM dschat_tasks;

INSERT INTO dschat_tasks_next (
    id, task_name, queue_name, status, args, run_after, enqueued_at,
    started_at, lease_expires_at, finished_at, attempts, max_attempts,
    return_value, errors, worker_ids
)
SELECT id, task_name, 'router', status, args, COALESCE(run_after, enqueued_at),
    enqueued_at, started_at,
    CASE WHEN status = 'running' THEN COALESCE(lease_expires_at, 0) ELSE NULL END,
    finished_at, attempts, max_attempts, return_value, errors, worker_ids
FROM router_tasks;

INSERT INTO dschat_tasks_next (
    id, task_name, queue_name, status, args, run_after, enqueued_at,
    started_at, lease_expires_at, finished_at, attempts, max_attempts,
    return_value, errors, worker_ids
)
SELECT wt.id, wt.task_name,
    COALESCE((
        SELECT 'worker:' || a.worker_name
        FROM assignments a
        WHERE a.ticket_id = CASE
            WHEN jsonb_typeof(wt.args) = 'number' THEN (wt.args #>> '{}')::bigint
        END
        ORDER BY a.id DESC LIMIT 1
    ), 'worker'),
    wt.status, wt.args, COALESCE(wt.run_after, wt.enqueued_at),
    wt.enqueued_at, wt.started_at,
    CASE WHEN wt.status = 'running' THEN COALESCE(wt.lease_expires_at, 0) ELSE NULL END,
    wt.finished_at, wt.attempts, wt.max_attempts, wt.return_value, wt.errors, wt.worker_ids
FROM worker_tasks wt;

DROP TABLE worker_tasks;
DROP TABLE router_tasks;
DROP TABLE dschat_tasks;
ALTER TABLE dschat_tasks_next RENAME TO dschat_tasks;

CREATE INDEX IF NOT EXISTS dschat_tasks_ready_idx
    ON dschat_tasks (queue_name, run_after, enqueued_at, id)
    WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS dschat_tasks_lease_idx
    ON dschat_tasks (queue_name, lease_expires_at, id)
    WHERE status = 'running';
