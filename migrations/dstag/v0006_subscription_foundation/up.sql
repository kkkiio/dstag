ALTER TABLE inputs ALTER COLUMN decision_id DROP NOT NULL;
ALTER TABLE inputs ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE inputs ADD COLUMN IF NOT EXISTS claimed_by_assignment_id BIGINT REFERENCES assignments(id);
ALTER TABLE inputs ADD COLUMN IF NOT EXISTS acted_at TIMESTAMPTZ;
ALTER TABLE inputs ADD COLUMN IF NOT EXISTS outcome TEXT;

ALTER TABLE thread_subscriptions ADD COLUMN IF NOT EXISTS kind VARCHAR(32) NOT NULL DEFAULT 'attached';
UPDATE thread_subscriptions s
SET kind='origin', dropped_at=NULL, drop_reason=NULL
FROM tickets t
WHERE s.ticket_id=t.id AND s.thread_id=t.origin_thread_id;
INSERT INTO thread_subscriptions(thread_id,ticket_id,kind)
SELECT t.origin_thread_id,t.id,'origin'
FROM tickets t
ON CONFLICT(thread_id,ticket_id) DO UPDATE
SET kind='origin', dropped_at=NULL, drop_reason=NULL;
ALTER TABLE thread_subscriptions DROP CONSTRAINT IF EXISTS thread_subscriptions_kind_check;
ALTER TABLE thread_subscriptions ADD CONSTRAINT thread_subscriptions_kind_check
CHECK (kind IN ('origin','attached','context'));
ALTER TABLE thread_subscriptions DROP CONSTRAINT IF EXISTS thread_subscriptions_origin_protected;
ALTER TABLE thread_subscriptions ADD CONSTRAINT thread_subscriptions_origin_protected
CHECK (kind <> 'origin' OR dropped_at IS NULL);
CREATE UNIQUE INDEX IF NOT EXISTS thread_subscriptions_one_origin
ON thread_subscriptions(ticket_id) WHERE kind='origin';

CREATE UNIQUE INDEX IF NOT EXISTS inputs_ticket_trigger_unique
ON inputs(ticket_id,trigger_id) WHERE trigger_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS trigger_dispositions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trigger_id BIGINT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    subscription_kind VARCHAR(32) NOT NULL
        CHECK (subscription_kind IN ('origin','attached','context')),
    input_id BIGINT REFERENCES inputs(id) ON DELETE SET NULL,
    owned BOOLEAN NOT NULL DEFAULT FALSE,
    handback_reason TEXT,
    handed_back_at TIMESTAMPTZ,
    released_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (trigger_id,ticket_id)
);

CREATE INDEX IF NOT EXISTS trigger_dispositions_ticket_idx
ON trigger_dispositions(ticket_id, created_at);

CREATE INDEX IF NOT EXISTS trigger_dispositions_owner_idx
ON trigger_dispositions(trigger_id) WHERE owned AND released_at IS NULL;

CREATE TABLE IF NOT EXISTS router_notices (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    trigger_id BIGINT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    handled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (trigger_id,ticket_id)
);

CREATE INDEX IF NOT EXISTS router_notices_pending_idx
ON router_notices(channel_id, created_at) WHERE handled_at IS NULL;
