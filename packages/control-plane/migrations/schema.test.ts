import { PGlite } from "@electric-sql/pglite"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const schemaPath = fileURLToPath(new URL("./schema.sql", import.meta.url))

describe("control-plane schema", () => {
  it("applies and supports the minimal end-to-end domain chain", async () => {
    const db = await PGlite.create()

    try {
      await db.exec(await readFile(schemaPath, "utf8"))

      await db.exec(`
        INSERT INTO channels (alias, name)
        VALUES ('general', 'General');

        INSERT INTO sources (channel_id, alias, type, name, is_default)
        VALUES (1, 'slack-main', 'slack', 'Main Slack', TRUE);

        INSERT INTO threads (source_id, alias, external_key, meta)
        VALUES (1, 'slack-thread-1', 'C123:1700000000.000001', '{"channel_id":"C123","thread_ts":"1700000000.000001"}'::jsonb);

        INSERT INTO triggers (
          source_id, alias, actor, is_human, addressed, occurred_at, content_snapshot, preview
        ) VALUES (
          1, 'trigger-1', 'U123', TRUE, 'mention', NOW(), '@ds investigate this issue', '@ds investigate this issue'
        );

        INSERT INTO trigger_threads (trigger_id, thread_id, is_primary)
        VALUES (1, 1, TRUE);

        INSERT INTO agent_sessions (channel_id, alias, role)
        VALUES (1, 'router-1', 'router');

        INSERT INTO evals (
          thread_id, router_session_id, primary_trigger_id, strength, actor, policy_version
        ) VALUES (
          1, 1, 1, 'explicit', 'U123', 'policy-v1'
        );

        INSERT INTO eval_triggers (eval_id, trigger_id)
        VALUES (1, 1);

        INSERT INTO decisions (eval_id, thread_id, kind, strength, policy_version)
        VALUES (1, 1, 'accept', 'explicit', 'policy-v1');

        INSERT INTO mandates (decision_id, policy_version, strength, scope, actor)
        VALUES (1, 'policy-v1', 'explicit', 'Investigate the issue', 'U123');

        INSERT INTO tickets (
          channel_id, decision_id, mandate_id, origin_thread_id, origin_trigger_id, alias, title
        ) VALUES (
          1, 1, 1, 1, 1, 'ticket-1', 'Investigate the issue'
        );

        INSERT INTO thread_subscriptions (thread_id, ticket_id)
        VALUES (1, 1);

        INSERT INTO agent_sessions (channel_id, parent_session_id, alias, role)
        VALUES (1, 1, 'worker-1', 'worker');

        INSERT INTO assignments (ticket_id, agent_session_id, alias)
        VALUES (1, 2, 'assignment-1');

        INSERT INTO inputs (ticket_id, kind, trigger_id, is_human)
        VALUES (1, 'trigger', 1, TRUE);

        INSERT INTO session_logs (
          session_id, sequence, entry_id, entry_type, custom_type, content, raw_data
        ) VALUES (
          2, 1, 'entry-1', 'custom', 'ds-tag.test.note', 'Worker session created',
          '{"type":"custom","id":"entry-1","parentId":null,"customType":"ds-tag.test.note"}'::jsonb
        );

        INSERT INTO outbox_messages (
          thread_id, ticket_id, agent_session_id, in_reply_to_trigger_id,
          kind, content, target
        ) VALUES (
          1, 1, 1, 1,
          'reply', 'I am investigating this now.', '{"channel_id":"C123","thread_ts":"1700000000.000001"}'::jsonb
        );
      `)

      const result = await db.query<{
        tickets: number
        assignments: number
        inputs: number
        outbox_messages: number
      }>(`
        SELECT
          (SELECT COUNT(*)::int FROM tickets) AS tickets,
          (SELECT COUNT(*)::int FROM assignments) AS assignments,
          (SELECT COUNT(*)::int FROM inputs) AS inputs,
          (SELECT COUNT(*)::int FROM outbox_messages) AS outbox_messages
      `)

      expect(result.rows).toEqual([
        {
          tickets: 1,
          assignments: 1,
          inputs: 1,
          outbox_messages: 1
        }
      ])
    } finally {
      await db.close()
    }
  })

  it("allows at most one active router session per channel", async () => {
    const db = await PGlite.create()

    try {
      await db.exec(await readFile(schemaPath, "utf8"))

      await db.exec(`
        INSERT INTO channels (alias, name)
        VALUES ('general', 'General');

        INSERT INTO agent_sessions (channel_id, alias, role)
        VALUES (1, 'router-1', 'router');
      `)

      await expect(
        db.exec(`
          INSERT INTO agent_sessions (channel_id, alias, role)
          VALUES (1, 'router-2', 'router');
        `)
      ).rejects.toThrow()

      await db.exec(`
        INSERT INTO agent_sessions (channel_id, alias, role, status)
        VALUES (1, 'worker-1', 'worker', 'running');
      `)

      await db.exec(`
        UPDATE agent_sessions SET status = 'ended', ended_at = NOW()
        WHERE alias = 'router-1';

        INSERT INTO agent_sessions (channel_id, alias, role)
        VALUES (1, 'router-2', 'router');
      `)

      const result = await db.query<{ count: number }>(`
        SELECT COUNT(*)::int AS count
        FROM agent_sessions
        WHERE role = 'router'
      `)

      expect(result.rows).toEqual([{ count: 2 }])
    } finally {
      await db.close()
    }
  })
})
