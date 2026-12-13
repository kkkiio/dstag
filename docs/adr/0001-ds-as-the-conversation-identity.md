# ADR 0001 — DS is the single conversational identity

Accepted on 2026-12-14

## Context

People ask for work, correct it, ask questions and stop it in Chat. A single request can involve several Workers with different models, providers and conversation histories. If each Worker speaks independently, people have to track who knows what and reconcile conflicting answers or commitments.

## Decision

People always address DS. The Router speaks for DS and owns the conversation across Worker changes, retries and AgentSession resets.

- The Router decides whether, when and where to send an acknowledgement, question, answer or result. It can use a Worker's words directly when appropriate.
- Workers return findings and questions to the Router. A normal final text response is sufficient. Workers cannot independently publish replies to the conversation.
- The Router considers the current Thread and any later corrections or stop requests before sharing a result. A Worker response cannot expand the Mandate.
- People can complete the interaction in Chat. Tickets and Assignments remain available for inspection without requiring people to address a Worker or identify a Ticket.

## Consequences

Each response has a single owner even when several Workers contribute. The system must retain enough context to associate a Worker response with its Assignment and the conversation it concerns. If the Router is unavailable, a pending result waits for it. This can add latency.

For example, Bob asks DS to investigate MySQL support. Alice asks about a C FFI adapter in the same Thread. A Worker can supply the technical evidence for both answers. DS responds in the Thread and respects Alice's request for planning only.

## Scope

This decision leaves Thread subscriptions, follow-up routing, notification batching and mute policy open. It does not require a separate model call for every outbound message.
