import {
  defineTool,
  type ToolDefinition
} from "@earendil-works/pi-coding-agent"
import type { JsonValue } from "@earendil-works/pi-ai"
import { type Static, Type } from "typebox"

const resourceGrammar = [
  "tickets: ticket cards, newest first",
  "triggers: trigger cards, newest first",
  "threads: threads, newest activity first",
  "thread/<id>: one thread with its tickets and triggers",
  "decisions: decisions, newest first",
  "decision/<id>: one decision with its audit",
  "ticket/<id>: one ticket with assignments and inputs",
  "ticket/<id>/assignments: its assignments, newest first",
  "ticket/<id>/inputs: its inputs, newest first",
  "ticket/<id>/result: its latest report",
  "trigger/<id>: one trigger's full text and routing metadata"
].join("; ")

const readInputSchema = Type.Object(
  {
    resource: Type.String({
      minLength: 1,
      description: `The resource, one of: ${resourceGrammar}.`
    }),
    offset: Type.Optional(
      Type.Integer({
        minimum: 0,
        description:
          "Copy next_offset from the previous page; it counts characters of a text and items of a list."
      })
    ),
    limit: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 8000,
        description:
          "Characters of a text, 4000 by default and 8000 at most, or items of a list, 20 by default and 50 at most."
      })
    )
  },
  { additionalProperties: false }
)

const routeItemSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("accept"),
      Type.Literal("attach"),
      Type.Literal("ignore"),
      Type.Literal("stop")
    ]),
    trigger_id: Type.String({
      description:
        "The candidate card's trigger_id; deciding it decides its batch."
    }),
    ticket_id: Type.Optional(
      Type.String({ description: "attach and stop: the ticket." })
    ),
    title: Type.Optional(
      Type.String({
        description:
          "accept: a short label of at most 200 characters describing the original request; no added requirements or implementation advice."
      })
    ),
    worktree_name: Type.Optional(
      Type.String({
        description:
          "accept: Meaningful short English ticket name, e.g. fix-plan-color. Translate Chinese titles into English; no Chinese, pinyin or generic ticket names. 1–4 lowercase words in kebab-case, at most 32 characters."
      })
    ),
    acknowledgement: Type.Optional(
      Type.String({
        description:
          "accept: one brief sentence of at most 100 words naming the concrete change and intended result in the source language. It is posted as a reply to the original source on acceptance, so do not quote the source; quote an earlier proposal briefly only when the trigger merely confirms it and the sentence does not already state it. No generic I will handle it."
      })
    ),
    note: Type.Optional(
      Type.String({
        description:
          "accept and attach: Optional routing background or explicit human constraint, at most 30 words. Never add implementation instructions or replace the original source."
      })
    ),
    reason: Type.Optional(
      Type.String({
        description:
          "ignore and stop: why, at most 500 characters; an ignore needs it."
      })
    )
  },
  { additionalProperties: false }
)

const routeInputSchema = Type.Object(
  {
    decisions: Type.Array(routeItemSchema, {
      minItems: 1,
      maxItems: 20
    })
  },
  { additionalProperties: false }
)

const ticketIdSchema = Type.Object(
  {
    ticket_id: Type.String()
  },
  { additionalProperties: false }
)

const ticketNoteInputSchema = Type.Object(
  {
    ticket_id: Type.String(),
    text: Type.String({
      minLength: 1,
      description:
        "A fact from other work, such as what another ticket found; it grants no authority."
    })
  },
  { additionalProperties: false }
)

const triggerIdSchema = Type.Object(
  {
    trigger_id: Type.String()
  },
  { additionalProperties: false }
)

const evalReadInputSchema = Type.Object(
  {
    trigger_id: Type.String({
      minLength: 1,
      description:
        "Original candidate ID returned by orchestrator_eval; every reference is scoped to this trigger."
    }),
    resource: Type.Union([
      Type.Literal("message"),
      Type.Literal("root"),
      Type.Literal("parent"),
      Type.Literal("thread"),
      Type.Literal("file"),
      Type.Literal("directory"),
      Type.Literal("image")
    ]),
    path: Type.Optional(
      Type.String({
        description: "Repository-relative path, only for file/directory."
      })
    ),
    message_id: Type.Optional(
      Type.String({
        description:
          "Only for message: omit for the trigger, or the id of a window message or stub."
      })
    ),
    cursor: Type.Optional(
      Type.String({
        description:
          "Only for thread: omit on the first page, then the next_cursor of the window or the cursor of next_read. Never a thread or message ID."
      })
    ),
    image_id: Type.Optional(
      Type.String({
        description: "Only for image: an image id the window or a read lists."
      })
    ),
    offset: Type.Optional(
      Type.Integer({
        minimum: 0,
        description:
          "Text pagination: copy next_offset; keep the other arguments unchanged. Images use 0."
      })
    )
  },
  { additionalProperties: false }
)

const ruleAssessmentSchema = Type.Object(
  {
    rule_id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,80}$" }),
    matched: Type.Boolean(),
    reason: Type.String({ minLength: 1, maxLength: 500 })
  },
  { additionalProperties: false }
)

const directionSchema = Type.Object(
  {
    implementation_requested: Type.Boolean(),
    target_basis: Type.Union([
      Type.Literal("specified"),
      Type.Literal("existing-standard"),
      Type.Literal("undetermined")
    ]),
    requires_design_decision: Type.Boolean(),
    evidence: Type.String({ minLength: 1, maxLength: 700 })
  },
  { additionalProperties: false }
)

const evalDecideInputSchema = Type.Object(
  {
    trigger_id: Type.String({ minLength: 1 }),
    decision: Type.Union([
      Type.Literal("accept"),
      Type.Literal("ignore"),
      Type.Literal("unavailable")
    ]),
    rule_assessments: Type.Array(ruleAssessmentSchema, {
      description: "One per enabled rule."
    }),
    direction: directionSchema,
    title: Type.String({ minLength: 1, maxLength: 160 }),
    worktree_name: Type.Optional(
      Type.String({
        maxLength: 32,
        pattern: "^[a-z]+(?:-[a-z0-9]+){0,3}$",
        description:
          "Meaningful short English ticket name, e.g. fix-plan-color."
      })
    ),
    scope: Type.String({ maxLength: 1500 }),
    intent_evidence: Type.Optional(
      Type.String({
        maxLength: 700,
        description:
          "For acceptance: the quotes that establish the three facts."
      })
    ),
    acknowledgement: Type.Optional(
      Type.String({
        description:
          "For acceptance: one sentence in the source language, posted as a reply to the trigger; omit only when a matched rule asks for silence."
      })
    ),
    reason: Type.String({ minLength: 1, maxLength: 500 })
  },
  { additionalProperties: false }
)

const replyInputSchema = Type.Object(
  {
    trigger_id: Type.Optional(
      Type.String({
        description: "The original human question, for an answer only."
      })
    ),
    ticket_id: Type.Optional(Type.String()),
    purpose: Type.Union([
      Type.Literal("answer"),
      Type.Literal("result"),
      Type.Literal("attention")
    ]),
    human_action: Type.Optional(
      Type.String({
        description:
          "Required for attention: the ticket's current attention question."
      })
    ),
    text: Type.String({ minLength: 1, maxLength: 20000 })
  },
  { additionalProperties: false }
)

const threadUnsubscribeInputSchema = Type.Object(
  {
    thread: Type.String({
      description:
        "Thread key, for example github:123 or feishu:<chat>:<root message>"
    })
  },
  { additionalProperties: false }
)

/** Promise client the router tools call into the control plane. */
export interface RouterOrchestrationClient {
  read(input: Static<typeof readInputSchema>): Promise<unknown>
  route(input: Static<typeof routeInputSchema>): Promise<unknown>
  ticketRetry(input: Static<typeof ticketIdSchema>): Promise<unknown>
  ticketRequestStatus(input: Static<typeof ticketIdSchema>): Promise<unknown>
  ticketNote(input: Static<typeof ticketNoteInputSchema>): Promise<unknown>
  triggerRequeue(input: Static<typeof triggerIdSchema>): Promise<unknown>
  eval(input: Static<typeof triggerIdSchema>): Promise<unknown>
  evalRead(input: Static<typeof evalReadInputSchema>): Promise<unknown>
  evalDecide(input: Static<typeof evalDecideInputSchema>): Promise<unknown>
  reply(input: Static<typeof replyInputSchema>): Promise<unknown>
  threadUnsubscribe(
    input: Static<typeof threadUnsubscribeInputSchema>
  ): Promise<unknown>
}

const resultOf = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value ?? null) }],
  details: {},
  structuredContent: (value ?? null) as JsonValue
})

/** Creates the prototype-baseline `orchestrator_*` routing and ticket-control tools. */
export const createOrchestratorTools = (
  client: RouterOrchestrationClient
): ToolDefinition[] => [
  defineTool({
    name: "orchestrator_read",
    label: "Orchestrator Read",
    description:
      "Read one page of a resource the resource parameter lists, such as the ticket list or a ticket. Follow next_offset, and next_resource where a page names one.",
    parameters: readInputSchema,
    execute: async (_toolCallId, params) => resultOf(await client.read(params))
  }),
  defineTool({
    name: "orchestrator_route",
    label: "Orchestrator Route",
    description:
      "Route candidates, one item each by the card's trigger_id, in one call: accept an explicit request as a new ticket, attach a trigger to an existing ticket, stop a ticket on a person's stop message, or ignore a candidate that needs no ticket or stop, as dispatch says. Items run in order and each is answered on its own; a refused item leaves the others. An inferred candidate may be ignored here; accepting one goes through orchestrator_eval_decide.",
    parameters: routeInputSchema,
    execute: async (_toolCallId, params) => resultOf(await client.route(params))
  }),
  defineTool({
    name: "orchestrator_ticket_retry",
    label: "Orchestrator Ticket Retry",
    description:
      "Start a new assignment on an explicit human request to retry a ticket whose worker reported failed or blocked, or whose input was not delivered; the stalled one ends.",
    parameters: ticketIdSchema,
    execute: async (_toolCallId, params) =>
      resultOf(await client.ticketRetry(params))
  }),
  defineTool({
    name: "orchestrator_ticket_request_status",
    label: "Orchestrator Ticket Request Status",
    description:
      "Ask the worker of an idle ticket, one whose turn ended without a report, for a status report; for other tickets it sends nothing and returns the card.",
    parameters: ticketIdSchema,
    execute: async (_toolCallId, params) =>
      resultOf(await client.ticketRequestStatus(params))
  }),
  defineTool({
    name: "orchestrator_ticket_note",
    label: "Orchestrator Ticket Note",
    description:
      "Tell a ticket's worker a fact from other work, such as what another ticket found; it grants no authority.",
    parameters: ticketNoteInputSchema,
    execute: async (_toolCallId, params) =>
      resultOf(await client.ticketNote(params))
  }),
  defineTool({
    name: "orchestrator_trigger_requeue",
    label: "Orchestrator Trigger Requeue",
    description:
      "Queue a trigger for a fresh assessment, such as after its Source's access changed; a follow-up that reached a ticket comes back only from its worker.",
    parameters: triggerIdSchema,
    execute: async (_toolCallId, params) =>
      resultOf(await client.triggerRequeue(params))
  }),
  defineTool({
    name: "orchestrator_eval",
    label: "Orchestrator Eval",
    description:
      "Load a proactive candidate's window and its thread's tickets; repeated calls reuse them.",
    parameters: triggerIdSchema,
    execute: async (_toolCallId, params) => resultOf(await client.eval(params))
  }),
  defineTool({
    name: "orchestrator_eval_read",
    label: "Orchestrator Eval Read",
    description:
      "Read more of a candidate's context, always with its trigger_id: a message or stub whole by message_id, an image by image_id, the root, the parent, a thread page by cursor, or a file or directory by path.",
    parameters: evalReadInputSchema,
    execute: async (_toolCallId, params) =>
      resultOf(await client.evalRead(params))
  }),
  defineTool({
    name: "orchestrator_eval_decide",
    label: "Orchestrator Eval Decide",
    description:
      "Record the decision of an assessment, as admission describes it, after orchestrator_eval with the same trigger_id.",
    parameters: evalDecideInputSchema,
    execute: async (_toolCallId, params) =>
      resultOf(await client.evalDecide(params))
  }),
  defineTool({
    name: "orchestrator_reply",
    label: "Orchestrator Reply",
    description:
      "Send an answer to a human question, a ready result, or attention requiring human action, as the replies section says; the gate refuses anything else, such as progress. purpose=result needs a ticket in person/review after a ready report, a completed or merged one, or a dropped one whose matched rule asks for a closing message. IM limit: 100 words.",
    parameters: replyInputSchema,
    execute: async (_toolCallId, params) => resultOf(await client.reply(params))
  }),
  defineTool({
    name: "orchestrator_thread_unsubscribe",
    label: "Orchestrator Thread Unsubscribe",
    description:
      "Drop every ticket subscription on a thread. Later messages there no longer reach those tickets as context; a new positive decision can subscribe it again.",
    parameters: threadUnsubscribeInputSchema,
    execute: async (_toolCallId, params) =>
      resultOf(await client.threadUnsubscribe(params))
  })
]
