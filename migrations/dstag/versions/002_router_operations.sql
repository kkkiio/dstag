ALTER TABLE eval_triggers ADD COLUMN IF NOT EXISTS requeued_at TIMESTAMPTZ;

ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_kind_check;

ALTER TABLE decisions ADD CONSTRAINT decisions_kind_check
    CHECK (kind IN ('accept', 'attach', 'reopen', 'stop', 'ignore', 'unavailable'));

ALTER TABLE session_logs DROP CONSTRAINT IF EXISTS session_logs_entry_type_check;

ALTER TABLE session_logs ADD CONSTRAINT session_logs_entry_type_check
    CHECK (entry_type IN (
        'message',
        'custom',
        'custom_message',
        'session_info'
    ));
