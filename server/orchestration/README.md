# Working with DS

Mention `@ds` in Chat to ask a question or request work. DS replies in the original thread. Add corrections and follow-up questions there. Mention DS again to get its attention immediately, even when it has paused notifications for that discussion.

To stop work, tell DS which request to stop. You can do this in the same thread. If you want to review work across conversations, enable Inspect in Channel settings and open Tickets in the [Web workspace](../../web/README.md).

## A follow-up on a Ticket-owned Thread

A person's message that reached a live Ticket by subscription takes no Eval: intake creates an owned Input for the Ticket, delivers it to the Assignment, and queues an ownership notice for the Router. The Router drains notices before any Eval batch, each notice as its own turn, and may only stop the Ticket at the person's request. The Worker decides the follow-up itself: it handles an in-scope request, or hands it back; once the last owner releases it, the follow-up becomes an Eval candidate carrying the Worker's reason.

```mermaid
sequenceDiagram
  autonumber
  actor A as Alice
  participant I as Intake
  participant R as Router
  participant W as Worker

  A->>I: writes a follow-up in a Thread an open Ticket owns
  I->>I: creates an owned Input and skips Eval for it
  I-->>R: queues an ownership notice
  I-->>W: delivers the owned Input to the Assignment
  Note over R,W: the notice turn and the worker turn run independently
  R->>R: notice turn reads the follow-up and allows only stop
  alt the follow-up is within the Ticket scope
    W->>A: answers or continues the work
  else the follow-up is out of scope
    W->>R: worker_handback with a reason
    Note over R: last owner released, the follow-up becomes an Eval candidate
    R->>A: the next Eval accepts, attaches or ignores it and replies in the thread
  end
  opt the person asked to stop
    R->>A: stops the Ticket and confirms in the thread
  end
```
