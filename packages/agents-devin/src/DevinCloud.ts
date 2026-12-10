import {
  WorkerAgent,
  WorkerAgentError,
  type SchedulerInput,
  type StartWorkerAssignment,
  type WorkerBinding,
  type WorkerMessage,
  type WorkerObservation,
  type WorkerReport,
  type WorkerStatus
} from "@ds-tag/agents-scheduler"
import { Context, Effect, flow, Layer, Schema } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse
} from "effect/http"

const defaultBaseUrl = "https://api.devin.ai"

export const DevinSessionStatus = Schema.Literals([
  "new",
  "claimed",
  "running",
  "exit",
  "error",
  "suspended",
  "resuming"
])

export const DevinSessionStatusDetail = Schema.Literals([
  "working",
  "waiting_for_user",
  "waiting_for_approval",
  "finished",
  "inactivity",
  "user_request",
  "usage_limit_exceeded",
  "out_of_credits",
  "out_of_quota",
  "no_quota_allocation",
  "payment_declined",
  "org_usage_limit_exceeded",
  "user_usage_limit_exceeded",
  "total_session_limit_exceeded",
  "contract_expired",
  "error"
])

export class DevinSession extends Schema.Class<DevinSession>(
  "ds-tag/agents-devin/DevinSession"
)({
  session_id: Schema.String,
  status: DevinSessionStatus,
  status_detail: Schema.optional(Schema.NullOr(DevinSessionStatusDetail)),
  structured_output: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
  ),
  pull_requests: Schema.optional(Schema.Array(Schema.Unknown)),
  child_session_ids: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.String))
  ),
  parent_session_id: Schema.optional(Schema.NullOr(Schema.String)),
  is_archived: Schema.optional(Schema.Boolean),
  created_at: Schema.Number,
  updated_at: Schema.Number
}) {}

export class DevinSessionMessage extends Schema.Class<DevinSessionMessage>(
  "ds-tag/agents-devin/DevinSessionMessage"
)({
  event_id: Schema.String,
  source: Schema.Literals(["devin", "user"]),
  message: Schema.String,
  created_at: Schema.Number,
  origin: Schema.optional(Schema.NullOr(Schema.String)),
  user_id: Schema.optional(Schema.NullOr(Schema.String)),
  username: Schema.optional(Schema.NullOr(Schema.String))
}) {}

export class DevinSessionMessagesPage extends Schema.Class<DevinSessionMessagesPage>(
  "ds-tag/agents-devin/DevinSessionMessagesPage"
)({
  items: Schema.Array(DevinSessionMessage),
  end_cursor: Schema.optional(Schema.NullOr(Schema.String)),
  has_next_page: Schema.optional(Schema.Boolean),
  total: Schema.optional(Schema.NullOr(Schema.Number))
}) {}

export type DevinMode =
  | "normal"
  | "fast"
  | "fusion"
  | "lite"
  | "ultra"
  | "fast-ultra"
  | "swe-2-medium"
  | "swe-2-high"
  | "swe-2-max"

export interface CreateDevinSessionInput {
  readonly prompt: string
  readonly attachmentUrls?: ReadonlyArray<string>
  readonly bypassApproval?: boolean
  readonly createAsUserId?: string
  readonly devinMode?: DevinMode
  readonly knowledgeIds?: ReadonlyArray<string>
  readonly maxAcuLimit?: number
  readonly memoryEnabled?: boolean
  readonly platform?: string
  readonly repos?: ReadonlyArray<string>
  readonly resumable?: boolean
  readonly structuredOutputRequired?: boolean
  readonly structuredOutputSchema?: Readonly<Record<string, unknown>>
  readonly tags?: ReadonlyArray<string>
}

export interface SendDevinMessageInput {
  readonly message: string
  readonly attachmentUrls?: ReadonlyArray<string>
  readonly messageAsUserId?: string
}

export interface DevinCloudConfig {
  readonly apiKey: string
  readonly orgId: string
  readonly baseUrl?: string
}

export class DevinApiError extends Schema.TaggedError<DevinApiError>()(
  "DevinApiError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const apiError = (operation: string) => (cause: unknown) =>
  new DevinApiError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const createSessionBody = (input: CreateDevinSessionInput) => ({
  prompt: input.prompt,
  attachment_urls: input.attachmentUrls,
  bypass_approval: input.bypassApproval,
  create_as_user_id: input.createAsUserId,
  devin_mode: input.devinMode,
  knowledge_ids: input.knowledgeIds,
  max_acu_limit: input.maxAcuLimit,
  memory_enabled: input.memoryEnabled,
  platform: input.platform,
  repos: input.repos,
  resumable: input.resumable,
  structured_output_required: input.structuredOutputRequired,
  structured_output_schema: input.structuredOutputSchema,
  tags: input.tags
})

export class DevinCloud extends Context.Service<
  DevinCloud,
  {
    createSession(
      input: CreateDevinSessionInput
    ): Effect.Effect<DevinSession, DevinApiError>
    getSession(devinId: string): Effect.Effect<DevinSession, DevinApiError>
    sendMessage(
      devinId: string,
      input: SendDevinMessageInput
    ): Effect.Effect<DevinSession, DevinApiError>
    listMessages(
      devinId: string,
      options?: { readonly after?: string; readonly first?: number }
    ): Effect.Effect<DevinSessionMessagesPage, DevinApiError>
    terminateSession(
      devinId: string,
      options?: { readonly archive?: boolean }
    ): Effect.Effect<DevinSession, DevinApiError>
  }
>()("ds-tag/agents-devin/DevinCloud") {
  static readonly layer = (config: DevinCloudConfig): Layer.Layer<DevinCloud> =>
    Layer.effect(
      DevinCloud,
      Effect.gen(function* () {
        const baseUrl = (config.baseUrl ?? defaultBaseUrl).replace(/\/$/, "")
        const sessionsPath = `/v3/organizations/${encodeURIComponent(config.orgId)}/sessions`
        const sessionPath = (devinId: string) =>
          `${sessionsPath}/${encodeURIComponent(devinId)}`
        const client = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(
            flow(
              HttpClientRequest.prependUrl(baseUrl),
              HttpClientRequest.bearerToken(config.apiKey),
              HttpClientRequest.acceptJson
            )
          ),
          HttpClient.filterStatusOk
        )

        const createSession = Effect.fn("DevinCloud.createSession")(function* (
          input: CreateDevinSessionInput
        ) {
          return yield* HttpClientRequest.post(sessionsPath).pipe(
            HttpClientRequest.bodyJsonUnsafe(createSessionBody(input)),
            client.execute,
            Effect.flatMap(HttpClientResponse.schemaBodyJson(DevinSession)),
            Effect.mapError(apiError("createSession"))
          )
        })

        const getSession = Effect.fn("DevinCloud.getSession")(function* (
          devinId: string
        ) {
          return yield* client
            .get(sessionPath(devinId))
            .pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(DevinSession)),
              Effect.mapError(apiError("getSession"))
            )
        })

        const sendMessage = Effect.fn("DevinCloud.sendMessage")(function* (
          devinId: string,
          input: SendDevinMessageInput
        ) {
          return yield* HttpClientRequest.post(
            `${sessionPath(devinId)}/messages`
          ).pipe(
            HttpClientRequest.bodyJsonUnsafe({
              message: input.message,
              attachment_urls: input.attachmentUrls,
              message_as_user_id: input.messageAsUserId
            }),
            client.execute,
            Effect.flatMap(HttpClientResponse.schemaBodyJson(DevinSession)),
            Effect.mapError(apiError("sendMessage"))
          )
        })

        const listMessages = Effect.fn("DevinCloud.listMessages")(function* (
          devinId: string,
          options?: { readonly after?: string; readonly first?: number }
        ) {
          return yield* client
            .get(`${sessionPath(devinId)}/messages`, {
              urlParams: {
                after: options?.after,
                first: options?.first ?? 200
              }
            })
            .pipe(
              Effect.flatMap(
                HttpClientResponse.schemaBodyJson(DevinSessionMessagesPage)
              ),
              Effect.mapError(apiError("listMessages"))
            )
        })

        const terminateSession = Effect.fn("DevinCloud.terminateSession")(
          function* (
            devinId: string,
            options?: { readonly archive?: boolean }
          ) {
            return yield* HttpClientRequest.delete(sessionPath(devinId), {
              urlParams: { archive: options?.archive ?? false }
            }).pipe(
              client.execute,
              Effect.flatMap(HttpClientResponse.schemaBodyJson(DevinSession)),
              Effect.mapError(apiError("terminateSession"))
            )
          }
        )

        return DevinCloud.of({
          createSession,
          getSession,
          sendMessage,
          listMessages,
          terminateSession
        })
      })
    ).pipe(Layer.provide(FetchHttpClient.layer))
}

export const WorkerReportStructuredOutputSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    state: {
      type: "string",
      enum: ["progress", "waiting", "ready", "blocked", "failed", "dropped"]
    },
    summary: { type: "string" },
    question: { type: ["string", "null"] },
    askedBy: { type: "string" },
    answers: { type: "string" }
  },
  required: ["state", "summary"]
} as const

const WorkerReportSchema = Schema.Struct({
  state: Schema.Literals([
    "progress",
    "waiting",
    "ready",
    "blocked",
    "failed",
    "dropped"
  ]),
  summary: Schema.String,
  question: Schema.optional(Schema.NullOr(Schema.String)),
  askedBy: Schema.optional(Schema.String),
  answers: Schema.optional(Schema.String)
})

const isWorkerReport = Schema.is(WorkerReportSchema)

const DevinWorkerOptionsSchema = Schema.Struct({
  repos: Schema.optional(Schema.Array(Schema.String)),
  devinMode: Schema.optional(
    Schema.Literals([
      "normal",
      "fast",
      "fusion",
      "lite",
      "ultra",
      "fast-ultra",
      "swe-2-medium",
      "swe-2-high",
      "swe-2-max"
    ])
  ),
  maxAcuLimit: Schema.optional(Schema.Number),
  memoryEnabled: Schema.optional(Schema.Boolean),
  platform: Schema.optional(Schema.String)
})

const decodeDevinWorkerOptions = Schema.decodeUnknownEffect(
  DevinWorkerOptionsSchema
)

const workerError = (operation: string) => (error: DevinApiError) =>
  new WorkerAgentError({
    operation,
    message: error.message,
    cause: error
  })

const renderInput = (input: SchedulerInput) => {
  const labels = [
    `id=${input.id}`,
    `kind=${input.kind}`,
    input.human ? "human" : undefined,
    input.context ? "context" : undefined
  ]
    .filter((label) => label !== undefined)
    .join(" ")
  return `<input ${labels}>\n${input.text}\n</input>`
}

export const renderAssignmentPrompt = (
  input: StartWorkerAssignment
): string => {
  const inputs = input.inputs.map(renderInput).join("\n\n")
  return [
    "# Assignment",
    input.title,
    "",
    "# Mandate",
    input.mandateScope,
    "",
    "# Inputs",
    inputs,
    "",
    "# Reporting",
    "Report durable status with the structured output tool. Use state=progress while working, waiting when idle or waiting for more input, ready only when the result is ready for review, blocked or failed when a person must act, and dropped when there is nothing useful to do."
  ].join("\n")
}

const renderInputMessage = (input: SchedulerInput) => renderInput(input)

const toWorkerStatus = (session: DevinSession): WorkerStatus => {
  if (session.status === "error" || session.status_detail === "error")
    return "failed"
  if (session.status === "exit" || session.status_detail === "finished")
    return "finished"
  if (session.status === "suspended") return "suspended"
  if (
    session.status_detail === "waiting_for_user" ||
    session.status_detail === "waiting_for_approval"
  )
    return "waiting"
  return "running"
}

const toWorkerMessage = (message: DevinSessionMessage): WorkerMessage => ({
  eventId: message.event_id,
  source: message.source === "devin" ? "worker" : "user",
  text: message.message,
  createdAt: message.created_at,
  raw: message
})

const parseWorkerReport = (output: unknown): WorkerReport | undefined =>
  isWorkerReport(output) ? output : undefined

export class DevinWorkerAgent {
  static readonly layer: Layer.Layer<WorkerAgent, never, DevinCloud> =
    Layer.effect(
      WorkerAgent,
      Effect.gen(function* () {
        const devin = yield* DevinCloud

        const start = Effect.fn("DevinWorkerAgent.start")(function* (
          input: StartWorkerAssignment
        ) {
          const options = yield* decodeDevinWorkerOptions(
            input.options ?? {}
          ).pipe(
            Effect.mapError(
              (cause) =>
                new WorkerAgentError({
                  operation: "start",
                  message: cause.message,
                  cause
                })
            )
          )
          const session = yield* devin
            .createSession({
              prompt: renderAssignmentPrompt(input),
              repos: options.repos,
              devinMode: options.devinMode,
              maxAcuLimit: options.maxAcuLimit,
              memoryEnabled: options.memoryEnabled,
              platform: options.platform,
              resumable: true,
              structuredOutputRequired: true,
              structuredOutputSchema: WorkerReportStructuredOutputSchema
            })
            .pipe(Effect.mapError(workerError("start")))

          return {
            binding: {
              type: "devin",
              id: session.session_id
            },
            raw: session
          }
        })

        const send = Effect.fn("DevinWorkerAgent.send")(function* (
          binding: WorkerBinding,
          input: SchedulerInput
        ) {
          yield* devin
            .sendMessage(binding.id, {
              message: renderInputMessage(input)
            })
            .pipe(Effect.mapError(workerError("send")))
        })

        const observe = Effect.fn("DevinWorkerAgent.observe")(function* (
          binding: WorkerBinding,
          cursor?: string
        ) {
          const session = yield* devin
            .getSession(binding.id)
            .pipe(Effect.mapError(workerError("observe.getSession")))

          const messages: Array<DevinSessionMessage> = []
          let after = cursor
          let nextCursor = cursor
          while (true) {
            const page = yield* devin
              .listMessages(binding.id, {
                after,
                first: 200
              })
              .pipe(Effect.mapError(workerError("observe.listMessages")))
            messages.push(...page.items)
            if (page.end_cursor) nextCursor = page.end_cursor
            if (!page.has_next_page || !page.end_cursor) break
            after = page.end_cursor
          }

          return {
            status: toWorkerStatus(session),
            report: parseWorkerReport(session.structured_output),
            messages: messages.map(toWorkerMessage),
            cursor: nextCursor,
            raw: session
          } satisfies WorkerObservation
        })

        const terminate = Effect.fn("DevinWorkerAgent.terminate")(function* (
          binding: WorkerBinding
        ) {
          yield* devin
            .terminateSession(binding.id)
            .pipe(Effect.mapError(workerError("terminate")))
        })

        return WorkerAgent.of({
          start,
          send,
          observe,
          terminate
        })
      })
    )
}

export const devinWorkerAgentLayer = (
  config: DevinCloudConfig
): Layer.Layer<WorkerAgent> =>
  DevinWorkerAgent.layer.pipe(Layer.provide(DevinCloud.layer(config)))
