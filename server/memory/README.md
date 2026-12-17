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

## Wiki Index

The Router also maintains a Channel-scoped wiki index — small files holding the durable facts the Channel relies on. Six Codemode tools (`wiki_list`, `wiki_read`, `wiki_grep`, `wiki_write`, `wiki_edit`, `wiki_remove`) carry the whole-file interface; humans never edit it and request corrections through Chat. One Channel holds at most 10 files totalling 65536 characters, each at most 300 lines and 16384 characters, enforced transactionally with the current usage in the error. `GET /api/channels/:id/memory` projects the index read-only, and the Web Wiki tab appears for members only after the index exists.

## Roadmap

- L1 context injection is deferred: the content should be a curated account of recent work, not raw search snippets.
