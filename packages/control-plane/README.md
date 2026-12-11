# dstag server

The backend server for dstag.

## Channels

Isolate different channels for different purposes.

Each channel can have its own agent behavior configurations (e.g. model, system prompt, tools, etc.).

## Router Agent

Interact with users and delegate tasks to worker agents.

### Async Tools By Default

### Memory

The router agent is provided with memory system to help it remember things.

The default memory system is `RawLogs`, which stores raw conversation session logs and provides tools to retrieve them.

## Worker Agents

Worker agents perform delegated work.

They run in the background and need not converse with users directly, although they can leave notes in external systems such as GitHub issues and pull requests.

## Storage

Postgresql for persistent data storage.

## ER Diagram

```mermaid
erDiagram
    %% Scope of agents and threads
    Channel {
        int id
        string name
    }
    %% Event Sources tracked by system
    Source {
        int id
        int channel_id
        string type "dschat | Slack | GitHub | Email"
        string name
        string external_url
        bool is_default
    }

    Channel ||--o{ Source : "contains"

    Thread {
        int id
        int source_id
        string alias "Unique readable identifier"
        string summary "for Inline & Spill"
        string status "active | muted"
    }
    Source ||--o{ Thread : "contains"

    FilterPolicy {
        int id
        int source_id
        string condition "regex | js | ai_classify"
        json config "condition-specific configuration"
        bool is_active
        bool skip_record "Skip persist messages that matched this filter"
    }
    Source ||--o{ FilterPolicy : "has"

    Message {
        int id
        int thread_id
        string alias "Unique readable identifier"
        int reply_to_id "for Locality"
        string author
        string content_snapshot "full content (Spill)"
        string preview "truncated (Inline)"
    }
    Trigger {
        int id
        int target_session_id
        string reason "mention | reply | event | worker_reply | cron_watchdog"
        enum status "pending | processed | ignored"
    }
    Thread ||--o{ Message : "contains"
    Trigger }o--o{ Message : "includes"

    AgentSession {
        int id
        int channel_id
        int parent_session_id
        string alias
        string role "router | worker | watchdog"
        string status "idle | running"
        text summary "for Chain of Recall"
        json state_snapshot "Compute-Storage Separation"
    }
    %% consumes
    AgentSession ||--o{ Trigger : "consumes (in batches)"
    %% Create sub agent
    AgentSession ||--o{ AgentSession : "launch"

    %% subscription
    Thread }o--o{ AgentSession : "subscribes (Worker <-> Thread)"

    %% RawLogs for Memory
    SessionLogs {
        int session_id
        int sequence
        text content
        json raw_data
    }
    AgentSession ||--o{ SessionLogs : "generates"
```
