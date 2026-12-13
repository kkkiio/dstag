# Orchestration

Orchestration turns admitted Source events into authorized work. It uses Channel, Source and Router identities, not dschat accounts.

## Intake and decisions

`ingest` deduplicates each Source event and records its Trigger on the primary Thread. Active subscriptions deliver follow-ups directly as Inputs. Otherwise `begin_eval` freezes pending Triggers in occurrence order. A retry resumes the same batch; a different Router session, changed policy version or expired deadline requeues it.

`route` validates an active Eval and commits its Decision and effects together. Accept creates a Mandate, Ticket, pending Assignment, subscription and initial Inputs. Attach uses an existing open Ticket. Both catch up arrivals outside the frozen batch. Ignore records no work. Stop ends the Ticket and its active Assignments. Inferred work needs a separate assessment before authorization.

The model's final text is not a Decision. The `tickets` package only reads committed work for a caller-authorized Channel. The [Web workspace](../../web/README.md) presents those reads independently of the Chat timeline.
