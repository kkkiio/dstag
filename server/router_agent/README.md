# @dstag/router-agent

Router Agent implementation built on `earendil-works/pi-coding-agent`.
It provides an out-of-the-box `AgentSession` and Codemode execution environment.

## CodeMode as Execution Sandbox

CodeMode provides a sandboxed environment for the router agent to composite tools.
It tradeoff extensibility to gain efficient sandbox.

## Session journal

The `AgentSession` stores the session journal as jsonl file.
Crash recovery resumes the same session file when available.

Depending on the deployment environment (e.g. docker volume, k8s persistent volume), the recovery maybe be lossy.

## No Filesystem Access

No host project cwd is exposed intentionally.

Downloads may store using Codemode's built-in storage.

## Routing and Ticket Control Tools

The router does not perform arbitrary ticket CRUD.
It submits routing decisions and domain-specific ticket operations.

### Routing

- `orchestrator_read` — read routing resources such as triggers, threads, tickets, and decisions.
- `orchestrator_route` — submit one or more routing decisions: `accept`, `attach`, `ignore`, or `stop`.

`accept` creates the Mandate, Ticket, initial Assignment, and initial Thread subscription.
`attach` routes a Trigger or Thread into an existing Ticket.
Subscriptions deliver later messages deterministically without rerunning semantic routing.

```mermaid
flowchart
    T[Trigger] --> TH[Thread]
    TH --> E[Eval<br/>pending routing judgment]
    E --> D[Decision<br/>accept / attach / ignore / stop]
    D -->|accept| M[Mandate<br/>immutable authorization]
    M --> TI[Ticket<br/>authorized work]
    TI --> A[Assignment<br/>one execution attempt]
    A --> W[Worker Session]
    TI -. subscription .-> TH
```

An `accept` decision therefore creates the whole authorized work unit:

```mermaid
sequenceDiagram
    participant R as Router Agent
    participant C as Control Plane
    participant W as Worker

    R->>C: orchestrator_route accept
    C->>C: record Decision
    C->>C: create Mandate + Ticket + Assignment
    C->>C: subscribe Ticket to origin Thread
    C->>W: start or deliver initial Input
```

A Trigger that already belongs to a subscribed Thread does not need semantic routing again:

```mermaid
flowchart TD
    T[New Trigger] --> Q{Thread subscription hit?}
    Q -->|yes| I[Deliver Input to subscribed Ticket]
    I --> W[Worker handles it or hands it back]
    Q -->|no owned Ticket| E[Router Eval]
    E --> A[accept<br/>create Ticket]
    E --> B[attach<br/>route to existing Ticket]
    E --> C[ignore<br/>record no work]
    E --> D[stop<br/>stop Ticket]
    W -->|handback| E
```

Subscriptions are many-to-many. A Ticket can follow its origin Thread and later related Threads:

```mermaid
flowchart LR
    X[Thread X<br/>origin conversation] --> TI[Ticket A]
    Y[Thread Y<br/>related issue] --> TI
    Z[Thread Z<br/>pull request] --> TI
    X --> TB[Ticket B]
```

### Ticket Control

- `orchestrator_ticket_retry` — start a new Assignment for a retryable Ticket.
- `orchestrator_ticket_request_status` — request a status report from an idle worker.
- `orchestrator_ticket_note` — send a factual note to a Ticket's worker.

### Re-evaluation and Assessment

- `orchestrator_trigger_requeue` — queue a Trigger for a fresh Eval.
- `orchestrator_eval` — load the initial bounded context for an inferred or proactive candidate.
- `orchestrator_eval_read` — read additional messages, thread pages, attachments, or files for an active Eval.
- `orchestrator_eval_decide` — submit the outcome of an inferred or proactive candidate assessment.

### Communication and Subscription Correction

- `orchestrator_reply` — send an allowed reply through the control-plane Outbox.
- `orchestrator_thread_unsubscribe` — remove Ticket subscriptions from a Thread when the routing was wrong.

## Web Tools

- web_search
- web_fetch

## SessionLogs and Memory

SessionLogs projection and memory persistence are TODO. The pi session
journal file is currently the only durable runtime record; the binding's
`journalFilePath` and `runtimeSessionId` identify it for crash recovery.

## Source Tools

The toolset is extensible, so sources can provide additional tools.
For example, the dschat source can provide `send_message` tool to send messages including images and files.

### Memory

Memory system may provide tools to read and write memory.
For example, the `RawLogs` memory system can provide `memory_search_logs` tool to search previous session logs.

## Supported Models

- [x] deepseek/deepseek-flash
