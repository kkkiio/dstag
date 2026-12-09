# Ds Tag Server

The backend server for the Ds Tag system.

## Channels

Isolate different channels for different purposes.

Each channel can have its own agents and configurations (e.g. model, system prompt, tools, etc.).

## Main Agent

Interact with users and delegate works to worker agents.

### Async Tools By Default

### Memory

## Storage

Postgresql for persistent data storage.

## ER Diagram

```mermaid
erDiagram
    THREAD {
        string source_url
    }
    MESSAGE {
        string source_url
    }
    THREAD ||--o{ MESSAGE : "contains"
    TRIGGER {
        enum reason
    }
    TRIGGER ||--o{ MESSAGE : "includes"
```