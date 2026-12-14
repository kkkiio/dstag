ALTER TABLE assignments ADD COLUMN IF NOT EXISTS worker_type TEXT NOT NULL DEFAULT 'devin_cloud'
    CHECK (worker_type IN ('devin_cloud','server_agent'));

CREATE TABLE IF NOT EXISTS server_agent_grants (
    channel_id BIGINT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    encrypted_key BYTEA
);

CREATE OR REPLACE VIEW channel_workers AS
SELECT c.id AS channel_id, array_remove(ARRAY[
    CASE WHEN g.channel_id IS NOT NULL AND COALESCE((c.config->>'server_agent')::boolean,false) THEN 'server_agent' END,
    CASE WHEN COALESCE((c.config->>'devin_cloud')::boolean,true) THEN 'devin_cloud' END
],NULL) AS enabled
FROM channels c LEFT JOIN server_agent_grants g ON g.channel_id=c.id;
