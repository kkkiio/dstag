# Memory Roadmap

Implemented: `memory_search_logs` (Channel-scoped BM25 search over `memory_raw_logs`).

1. Write path: add a best-effort `log()` entry that records Pi session messages with a single `INSERT ... ON CONFLICT DO NOTHING` using the dedup index. Truncate `toolResult` content to 8KB at write; never truncate `user` or `assistant` content.
2. Journal integration: record Pi-backed sessions from router and `server_agent` workers through the write path.
3. ACP session capture: capture per-turn `agent_message` and `tool_call` events for cloud agents (`devin_cloud`), buffering and flushing them, with no replay after reconnect.
4. Add `memory_list_sessions`: group by `session_key` with activity bounds, scoped by the caller's Channel.
5. Add `memory_read_logs`: bounded, ordered reads of one `session_key`, scoped by the caller's Channel.
6. Tool wiring: expose all three memory tools in router evals through the orchestrator-tools Codemode pattern with prompt guidance.
7. L1 cache: inject frequently queried messages at session startup.
8. L2 wiki index: add agent tools to list, read and grep index files plus write, edit and remove them, with per-file size and file-count limits.
