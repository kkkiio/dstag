# RawLogs As Memory

This package records what agents say and lets later sessions retrieve it.

## RawLogs

`memory_raw_logs` is an append-only, Channel-scoped log.
Log records router and worker messages best-effort.
Tool-result text may be truncated only in these projections.

## Tools

- `memory_search_logs` — BM25 keyword search (ParadeDB `pdb.jieba`) with short previews.
- `memory_list_sessions` — sessions with message counts and activity bounds, most recent first.
- `memory_read_logs` — bounded, ordered reads of one session.

All tools are Codemode-exposed, bound to the caller's Channel.

## Context Injection as L1 Cache

TODO.

## Wiki Index as L2 Cache

The Router also maintains a Channel-scoped wiki index — small files holding the durable facts the Channel relies on.
Humans never edit the wiki directly; they request corrections through Chat.

Like other caches, the size is limited. 
One Channel holds at most 10 files totalling 65536 characters, each at most 300 lines and 16384 characters.
