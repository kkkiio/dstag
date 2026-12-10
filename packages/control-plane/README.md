# Ds Tag Server

The backend server for the Ds Tag system.

## Channels

Isolate different channels for different purposes.

Each channel can have its own agent behavior configurations (e.g. model, system prompt, tools, etc.). The current Router of a channel is the active `agent_sessions` row with `role='router'` for that channel; there is no separate long-lived router or worker identity.

## Main Agent

Interact with users and delegate works to worker agents.

### Async Tools By Default

### Memory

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
        string type "DsTag | Slack | GitHub | Email"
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
