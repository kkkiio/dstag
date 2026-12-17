# RawLogs As Memory

This package records what agents say and lets later sessions retrieve it. `memory_raw_logs` is an append-only, Channel-scoped log: `session_key` stores the producing AgentSession alias verbatim and is never parsed, and a generated `content_hash` with a unique index makes Turn retries idempotent.

## Write Path

- `log` records one message best-effort: a single `INSERT ... ON CONFLICT DO NOTHING`, database failures ignored, so logging never interrupts a session. `toolResult` content is truncated to 8192 characters at write time; `user` and `assistant` content is never truncated.
- `attach` subscribes a `mirror` listener onto a Pi `AgentSession`. The mirror records user, assistant and tool-result text under the session's `agent_sessions` alias. Router evals and Server Agent turns attach through it.
- The Devin Cloud worker captures its ACP events directly: the fresh prompt is logged at send time, `agent_message` and `tool_call` updates are buffered during the live turn and flushed when the turn settles, whatever its outcome. Replayed history after a reconnect is never re-recorded.

## Tools

- `memory_search_logs` — BM25 keyword search (ParadeDB `pdb.jieba`) with short previews.
- `memory_list_sessions` — sessions with message counts and activity bounds, most recent first.
- `memory_read_logs` — bounded, ordered reads of one session.

All three are Codemode-exposed, bound to the caller's Channel, and never expose `channel_id` to the model. Tool-result text may be truncated only in these projections.

## Roadmap

- Wire the three memory tools into Router evals with prompt guidance.
- L2 wiki index: agent-maintained, Channel-scoped index files in a table with per-file size and file-count limits, plus a read-only Web projection. No virtual file system.
- L1 context injection is deferred: the content should be a curated account of recent work, not raw search snippets.
