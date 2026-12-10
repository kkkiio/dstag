import { DatabaseId } from "@ds-tag/control-plane"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"

/** Web channel seed used by `ensureDefaults`. */
export interface WebChannelSeed {
  readonly alias: string
  readonly name: string
  readonly topic: string
  readonly privacy: "public" | "private"
}

/** Default channel set provisioned for the web workspace. */
export const defaultWebChannelSeeds: ReadonlyArray<WebChannelSeed> = [
  {
    alias: "general",
    name: "general",
    topic: "Team-wide coordination and agent supervision",
    privacy: "public"
  },
  {
    alias: "agents",
    name: "agents",
    topic: "Agent status, sessions, and assignment supervision",
    privacy: "public"
  },
  {
    alias: "incidents",
    name: "incidents",
    topic: "Incident triage and follow-up",
    privacy: "public"
  },
  {
    alias: "design",
    name: "design",
    topic: "Design discussion and review",
    privacy: "public"
  },
  {
    alias: "deployments",
    name: "deployments",
    topic: "Deployment events and rollout tracking",
    privacy: "public"
  }
]

/** Source type and label used by the web ingestion source. */
export const webSourceType = "web"

/** Actor recorded on web-posted triggers. */
export const webActor = "you"

const addressedPattern = /@(ds|router|devin)\b/i

/**
 * Detects whether message text addresses the agent system.
 *
 * Returns `"mention"` when the text contains `@ds`, `@router`, or `@devin`
 * case-insensitively, and `null` otherwise.
 */
export const detectAddressed = (text: string): "mention" | null =>
  addressedPattern.test(text) ? "mention" : null

/** Identity pair returned after one web ingestion write. */
export interface WebIngestResult {
  readonly threadId: string
  readonly triggerId: string
}

/** A web ingestion validation, lookup, or persistence failure. */
export class WebSourceError extends Schema.TaggedError<WebSourceError>()(
  "WebSourceError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

/** Raised when the addressed channel or thread does not exist. */
export class WebNotFoundError extends Schema.TaggedError<WebNotFoundError>()(
  "WebNotFoundError",
  {
    resource: Schema.Literals(["channel", "thread"]),
    resourceId: Schema.String,
    message: Schema.String
  }
) {}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const toWebSourceError = (operation: string) => (cause: unknown) =>
  cause instanceof WebSourceError || cause instanceof WebNotFoundError
    ? cause
    : new WebSourceError({
        operation,
        message: errorMessage(cause),
        cause
      })

const jsonText = (value: unknown) => JSON.stringify(value ?? null)

/**
 * Web ingestion and provisioning service backed by the control-plane schema.
 *
 * `ensureDefaults` idempotently seeds the default channels and one default
 * web source per channel. `postChannelMessage` creates a new thread plus its
 * root trigger in one transaction; `postThreadReply` appends a trigger to an
 * existing thread and fans the reply out as undelivered trigger Inputs to
 * every open Ticket subscribed to that thread.
 */
export class WebSource extends Context.Service<
  WebSource,
  {
    ensureDefaults(): Effect.Effect<void, WebSourceError>
    postChannelMessage(input: {
      readonly channelId: string
      readonly text: string
    }): Effect.Effect<WebIngestResult, WebSourceError | WebNotFoundError>
    postThreadReply(input: {
      readonly threadId: string
      readonly text: string
    }): Effect.Effect<WebIngestResult, WebSourceError | WebNotFoundError>
  }
>()("ds-tag/source-web/WebSource") {
  /** WebSource layer requiring `SqlClient.SqlClient`. */
  static readonly layer: Layer.Layer<WebSource, never, SqlClient.SqlClient> =
    Layer.effect(
      WebSource,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient

        const seedDefaults = (
          seeds: ReadonlyArray<WebChannelSeed>
        ): Effect.Effect<void, WebSourceError> =>
          sql
            .withTransaction(
              Effect.gen(function* () {
                for (const seed of seeds) {
                  yield* sql`
                  INSERT INTO channels (alias, name, config)
                  VALUES (
                    ${seed.alias},
                    ${seed.name},
                    ${jsonText({ topic: seed.topic, privacy: seed.privacy })}::jsonb
                  )
                  ON CONFLICT (alias) DO NOTHING
                `
                  const channels = yield* sql<{ readonly id: string }>`
                  SELECT id::text AS id FROM channels WHERE alias = ${seed.alias}
                `
                  const channel = channels[0]
                  if (channel === undefined) {
                    return yield* new WebSourceError({
                      operation: "ensureDefaults",
                      message: `Channel ${seed.alias} could not be provisioned`
                    })
                  }
                  yield* sql`
                  INSERT INTO sources (channel_id, alias, type, name, is_default)
                  VALUES (
                    ${channel.id}::bigint,
                    ${`web-${seed.alias}`},
                    ${webSourceType},
                    ${"Web"},
                    TRUE
                  )
                  ON CONFLICT (alias) DO NOTHING
                `
                }
              })
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new WebSourceError({
                    operation: "ensureDefaults",
                    message: errorMessage(cause),
                    cause
                  })
              )
            )

        const requireChannel = (channelId: string) =>
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly id: string }>`
              SELECT id::text AS id
              FROM channels
              WHERE id::text = ${channelId} OR alias = ${channelId}
              LIMIT 1
            `
            const channel = rows[0]
            if (channel === undefined) {
              return yield* new WebNotFoundError({
                resource: "channel",
                resourceId: channelId,
                message: `Channel ${channelId} does not exist`
              })
            }
            return channel
          })

        const requireDefaultSource = (channelId: string, operation: string) =>
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly id: string }>`
              SELECT id::text AS id
              FROM sources
              WHERE channel_id = ${channelId}::bigint
                AND type = ${webSourceType}
                AND is_default
              LIMIT 1
            `
            const source = rows[0]
            if (source === undefined) {
              return yield* new WebSourceError({
                operation,
                message: `Channel ${channelId} has no default web source`
              })
            }
            return source
          })

        const insertTrigger = Effect.fnUntraced(function* (input: {
          readonly sourceId: string
          readonly threadId: string
          readonly text: string
        }) {
          const triggerAlias = `web-trigger-${randomUUID()}`
          const occurredAt = new Date().toISOString()
          const rows = yield* sql<{ readonly id: string }>`
            INSERT INTO triggers (
              source_id,
              alias,
              actor,
              is_human,
              addressed,
              occurred_at,
              content_snapshot,
              preview,
              meta
            ) VALUES (
              ${input.sourceId}::bigint,
              ${triggerAlias},
              ${webActor},
              TRUE,
              ${detectAddressed(input.text)},
              ${occurredAt}::timestamptz,
              ${input.text},
              ${input.text.slice(0, 140)},
              ${jsonText({ transport: "web" })}::jsonb
            )
            RETURNING id::text AS id
          `
          const trigger = rows[0]
          if (trigger === undefined) {
            return yield* new WebSourceError({
              operation: "insertTrigger",
              message: "Trigger insert returned no id"
            })
          }
          yield* sql`
            INSERT INTO trigger_threads (trigger_id, thread_id, is_primary)
            VALUES (${trigger.id}::bigint, ${input.threadId}::bigint, TRUE)
          `
          yield* sql`
            UPDATE threads
            SET last_trigger_at = ${occurredAt}::timestamptz, updated_at = NOW()
            WHERE id = ${input.threadId}::bigint
          `
          return { triggerId: trigger.id }
        })

        const postChannelMessage = Effect.fn("WebSource.postChannelMessage")(
          function* (input: {
            readonly channelId: string
            readonly text: string
          }) {
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const channel = yield* requireChannel(input.channelId)
                const source = yield* requireDefaultSource(
                  channel.id,
                  "postChannelMessage"
                )
                const threadAlias = `web-thread-${randomUUID()}`
                const externalKey = `web-${randomUUID()}`
                const summary =
                  input.text.length > 140
                    ? `${input.text.slice(0, 137)}...`
                    : input.text
                const threads = yield* sql<{ readonly id: string }>`
                  INSERT INTO threads (source_id, alias, external_key, summary, meta)
                  VALUES (
                    ${source.id}::bigint,
                    ${threadAlias},
                    ${externalKey},
                    ${summary},
                    ${jsonText({ title: summary })}::jsonb
                  )
                  RETURNING id::text AS id
                `
                const thread = threads[0]
                if (thread === undefined) {
                  return yield* new WebSourceError({
                    operation: "postChannelMessage",
                    message: "Thread insert returned no id"
                  })
                }
                const { triggerId } = yield* insertTrigger({
                  sourceId: source.id,
                  threadId: thread.id,
                  text: input.text
                })
                return {
                  threadId: thread.id,
                  triggerId
                } satisfies WebIngestResult
              })
            )
          },
          Effect.mapError(toWebSourceError("postChannelMessage"))
        )

        const postThreadReply = Effect.fn("WebSource.postThreadReply")(
          function* (input: {
            readonly threadId: string
            readonly text: string
          }) {
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const threads = yield* sql<{
                  readonly id: string
                  readonly source_id: string
                }>`
                  SELECT th.id::text AS id, th.source_id::text AS source_id
                  FROM threads th
                  JOIN sources s ON s.id = th.source_id
                  WHERE s.type = ${webSourceType}
                    AND (th.id::text = ${input.threadId} OR th.alias = ${input.threadId})
                  LIMIT 1
                  FOR UPDATE OF th
                `
                const thread = threads[0]
                if (thread === undefined) {
                  return yield* new WebNotFoundError({
                    resource: "thread",
                    resourceId: input.threadId,
                    message: `Thread ${input.threadId} does not exist`
                  })
                }

                const { triggerId } = yield* insertTrigger({
                  sourceId: thread.source_id,
                  threadId: thread.id,
                  text: input.text
                })

                yield* sql`
                  INSERT INTO inputs (
                    ticket_id,
                    kind,
                    trigger_id,
                    payload,
                    is_human,
                    is_context
                  )
                  SELECT
                    ts.ticket_id,
                    'trigger',
                    ${triggerId}::bigint,
                    ${jsonText({
                      threadId: thread.id,
                      reply: true
                    })}::jsonb,
                    TRUE,
                    FALSE
                  FROM thread_subscriptions ts
                  JOIN tickets t ON t.id = ts.ticket_id
                  WHERE ts.thread_id = ${thread.id}::bigint
                    AND ts.dropped_at IS NULL
                    AND t.status = 'open'
                `

                return {
                  threadId: thread.id,
                  triggerId
                } satisfies WebIngestResult
              })
            )
          },
          Effect.mapError(toWebSourceError("postThreadReply"))
        )

        return WebSource.of({
          ensureDefaults: () => seedDefaults(defaultWebChannelSeeds),
          postChannelMessage,
          postThreadReply
        })
      })
    )
}
