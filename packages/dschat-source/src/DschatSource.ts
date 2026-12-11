import {
  channelSettingsFromConfig,
  mergeChannelSettingsIntoConfig,
  type ChannelSettings,
  type ChannelSettingsPatch,
  type ReactionDto
} from "@dstag/control-plane"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"

/** dschat channel seed used by `ensureDefaults`. */
export interface DschatChannelSeed {
  readonly alias: string
  readonly name: string
  readonly topic: string
  readonly privacy: "public" | "private"
}

/** Default channel set provisioned for dschat. */
export const defaultDschatChannelSeeds: ReadonlyArray<DschatChannelSeed> = [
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

/** Source type and label used by the dschat ingestion source. */
export const dschatSourceType = "dschat"

/** Actor recorded on dschat-posted triggers. */
export const dschatActor = "you"

const addressedPattern = /@ds\b/i

/**
 * Detects whether message text addresses the agent system.
 *
 * Returns `"mention"` when the text contains `@ds` case-insensitively,
 * and `null` otherwise.
 */
export const detectAddressed = (text: string): "mention" | null =>
  addressedPattern.test(text) ? "mention" : null

/** Identity pair returned after one dschat ingestion write. */
export interface DschatIngestResult {
  readonly threadId: string
  readonly triggerId: string
}

/** A dschat ingestion validation, lookup, or persistence failure. */
export class DschatSourceError extends Schema.TaggedError<DschatSourceError>()(
  "DschatSourceError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

/** Raised when the addressed channel or thread does not exist. */
export class DschatNotFoundError extends Schema.TaggedError<DschatNotFoundError>()(
  "DschatNotFoundError",
  {
    resource: Schema.Literals(["channel", "thread", "conversationItem"]),
    resourceId: Schema.String,
    message: Schema.String
  }
) {}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const toDschatSourceError = (operation: string) => (cause: unknown) =>
  cause instanceof DschatSourceError || cause instanceof DschatNotFoundError
    ? cause
    : new DschatSourceError({
        operation,
        message: errorMessage(cause),
        cause
      })

const jsonText = (value: unknown) => JSON.stringify(value ?? null)

/**
 * dschat ingestion and provisioning service backed by the control-plane schema.
 *
 * `ensureDefaults` idempotently seeds the default channels and one default
 * dschat source per channel. `postChannelMessage` creates a new thread plus its
 * root trigger in one transaction; `postThreadReply` appends a trigger to an
 * existing thread and fans the reply out as undelivered trigger Inputs to
 * every open Ticket subscribed to that thread. Channel settings methods read
 * and merge channel-scoped router/presentation configuration stored in the
 * channel JSONB config.
 */
export class DschatSource extends Context.Service<
  DschatSource,
  {
    ensureDefaults(): Effect.Effect<void, DschatSourceError>
    postChannelMessage(input: {
      readonly channelId: string
      readonly text: string
      readonly actor?: string
    }): Effect.Effect<
      DschatIngestResult,
      DschatSourceError | DschatNotFoundError
    >
    postThreadReply(input: {
      readonly threadId: string
      readonly text: string
      readonly actor?: string
    }): Effect.Effect<
      DschatIngestResult,
      DschatSourceError | DschatNotFoundError
    >
    getChannelSettings(
      channelId: string
    ): Effect.Effect<ChannelSettings, DschatSourceError | DschatNotFoundError>
    updateChannelSettings(input: {
      readonly channelId: string
      readonly patch: ChannelSettingsPatch
    }): Effect.Effect<ChannelSettings, DschatSourceError | DschatNotFoundError>
    toggleReaction(input: {
      readonly itemId: string
      readonly emoji: string
      readonly userId: string
    }): Effect.Effect<
      {
        readonly itemId: string
        readonly reactions: ReadonlyArray<ReactionDto>
      },
      DschatSourceError | DschatNotFoundError
    >
  }
>()("dstag/dschat-source/DschatSource") {
  /** DschatSource layer requiring `SqlClient.SqlClient`. */
  static readonly layer: Layer.Layer<DschatSource, never, SqlClient.SqlClient> =
    Layer.effect(
      DschatSource,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient

        const seedDefaults = (
          seeds: ReadonlyArray<DschatChannelSeed>
        ): Effect.Effect<void, DschatSourceError> =>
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
                    return yield* new DschatSourceError({
                      operation: "ensureDefaults",
                      message: `Channel ${seed.alias} could not be provisioned`
                    })
                  }
                  yield* sql`
                  INSERT INTO sources (channel_id, alias, type, name, is_default)
                  VALUES (
                    ${channel.id}::bigint,
                    ${`dschat-${seed.alias}`},
                    ${dschatSourceType},
                    ${"dschat"},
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
                  new DschatSourceError({
                    operation: "ensureDefaults",
                    message: errorMessage(cause),
                    cause
                  })
              )
            )

        const requireChannel = (channelId: string) =>
          Effect.gen(function* () {
            const rows = yield* sql<{
              readonly id: string
              readonly config: Record<string, unknown>
            }>`
              SELECT id::text AS id, config
              FROM channels
              WHERE id::text = ${channelId} OR alias = ${channelId}
              LIMIT 1
            `
            const channel = rows[0]
            if (channel === undefined) {
              return yield* new DschatNotFoundError({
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
                AND type = ${dschatSourceType}
                AND is_default
              LIMIT 1
            `
            const source = rows[0]
            if (source === undefined) {
              return yield* new DschatSourceError({
                operation,
                message: `Channel ${channelId} has no default dschat source`
              })
            }
            return source
          })

        const insertTrigger = Effect.fnUntraced(function* (input: {
          readonly sourceId: string
          readonly threadId: string
          readonly text: string
          readonly actor?: string
        }) {
          const triggerAlias = `dschat-trigger-${randomUUID()}`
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
              ${input.actor ?? dschatActor},
              TRUE,
              ${detectAddressed(input.text)},
              ${occurredAt}::timestamptz,
              ${input.text},
              ${input.text.slice(0, 140)},
              ${jsonText({ transport: "dschat" })}::jsonb
            )
            RETURNING id::text AS id
          `
          const trigger = rows[0]
          if (trigger === undefined) {
            return yield* new DschatSourceError({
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

        const postChannelMessage = Effect.fn("DschatSource.postChannelMessage")(
          function* (input: {
            readonly channelId: string
            readonly text: string
            readonly actor?: string
          }) {
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const channel = yield* requireChannel(input.channelId)
                const source = yield* requireDefaultSource(
                  channel.id,
                  "postChannelMessage"
                )
                const threadAlias = `dschat-thread-${randomUUID()}`
                const externalKey = `dschat-${randomUUID()}`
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
                  return yield* new DschatSourceError({
                    operation: "postChannelMessage",
                    message: "Thread insert returned no id"
                  })
                }
                const { triggerId } = yield* insertTrigger({
                  sourceId: source.id,
                  threadId: thread.id,
                  text: input.text,
                  actor: input.actor
                })
                return {
                  threadId: thread.id,
                  triggerId
                } satisfies DschatIngestResult
              })
            )
          },
          Effect.mapError(toDschatSourceError("postChannelMessage"))
        )

        const postThreadReply = Effect.fn("DschatSource.postThreadReply")(
          function* (input: {
            readonly threadId: string
            readonly text: string
            readonly actor?: string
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
                  WHERE s.type = ${dschatSourceType}
                    AND (th.id::text = ${input.threadId} OR th.alias = ${input.threadId})
                  LIMIT 1
                  FOR UPDATE OF th
                `
                const thread = threads[0]
                if (thread === undefined) {
                  return yield* new DschatNotFoundError({
                    resource: "thread",
                    resourceId: input.threadId,
                    message: `Thread ${input.threadId} does not exist`
                  })
                }

                const { triggerId } = yield* insertTrigger({
                  sourceId: thread.source_id,
                  threadId: thread.id,
                  text: input.text,
                  actor: input.actor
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
                } satisfies DschatIngestResult
              })
            )
          },
          Effect.mapError(toDschatSourceError("postThreadReply"))
        )

        const parseConversationItemId = (itemId: string) => {
          const match = /^(trigger|outbox)-([1-9]\d*)$/.exec(itemId)
          if (match === null) return null
          return {
            kind: match[1] as "trigger" | "outbox",
            id: match[2]!
          }
        }

        const reactionsForItem = (
          kind: "trigger" | "outbox",
          itemId: string,
          userId: string
        ) =>
          sql<{
            readonly emoji: string
            readonly count: number
            readonly active: boolean
          }>`
            SELECT
              emoji,
              COUNT(*)::int AS count,
              BOOL_OR(user_id = ${userId}) AS active
            FROM dschat_message_reactions
            WHERE item_kind = ${kind}
              AND item_id = ${itemId}::bigint
            GROUP BY emoji
            ORDER BY MIN(created_at), emoji
          `

        const requireConversationItem = Effect.fnUntraced(function* (
          kind: "trigger" | "outbox",
          itemId: string
        ) {
          const rows =
            kind === "trigger"
              ? yield* sql<{ readonly id: string }>`
                  SELECT id::text AS id FROM triggers WHERE id = ${itemId}::bigint
                `
              : yield* sql<{ readonly id: string }>`
                  SELECT id::text AS id FROM outbox_messages WHERE id = ${itemId}::bigint
                `
          if (rows[0] === undefined) {
            return yield* new DschatNotFoundError({
              resource: "conversationItem",
              resourceId: `${kind}-${itemId}`,
              message: `Conversation item ${kind}-${itemId} does not exist`
            })
          }
        })

        const toggleReaction = Effect.fn("DschatSource.toggleReaction")(
          function* (input: {
            readonly itemId: string
            readonly emoji: string
            readonly userId: string
          }) {
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const parsed = parseConversationItemId(input.itemId)
                if (parsed === null) {
                  return yield* new DschatNotFoundError({
                    resource: "conversationItem",
                    resourceId: input.itemId,
                    message: `Conversation item ${input.itemId} does not exist`
                  })
                }
                yield* requireConversationItem(parsed.kind, parsed.id)

                const existing = yield* sql<{ readonly id: string }>`
                  SELECT id::text AS id
                  FROM dschat_message_reactions
                  WHERE item_kind = ${parsed.kind}
                    AND item_id = ${parsed.id}::bigint
                    AND user_id = ${input.userId}
                    AND emoji = ${input.emoji}
                  LIMIT 1
                `
                if (existing[0] === undefined) {
                  yield* sql`
                    INSERT INTO dschat_message_reactions (
                      item_kind, item_id, user_id, emoji
                    ) VALUES (
                      ${parsed.kind}, ${parsed.id}::bigint, ${input.userId}, ${input.emoji}
                    )
                  `
                } else {
                  yield* sql`
                    DELETE FROM dschat_message_reactions
                    WHERE id = ${existing[0].id}::bigint
                  `
                }

                const reactions = yield* reactionsForItem(
                  parsed.kind,
                  parsed.id,
                  input.userId
                )
                return {
                  itemId: input.itemId,
                  reactions
                }
              })
            )
          },
          Effect.mapError(toDschatSourceError("toggleReaction"))
        )

        const getChannelSettings = Effect.fn("DschatSource.getChannelSettings")(
          function* (channelId: string) {
            const channel = yield* requireChannel(channelId)
            return channelSettingsFromConfig(channel.config)
          },
          Effect.mapError(toDschatSourceError("getChannelSettings"))
        )

        const updateChannelSettings = Effect.fn(
          "DschatSource.updateChannelSettings"
        )(
          function* (input: {
            readonly channelId: string
            readonly patch: ChannelSettingsPatch
          }) {
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const channel = yield* requireChannel(input.channelId)
                const merged = mergeChannelSettingsIntoConfig(
                  channel.config,
                  input.patch
                )
                yield* sql`
                  UPDATE channels
                  SET config = ${jsonText(merged.config)}::jsonb, updated_at = NOW()
                  WHERE id = ${channel.id}::bigint
                `
                return merged.settings
              })
            )
          },
          Effect.mapError(toDschatSourceError("updateChannelSettings"))
        )

        return DschatSource.of({
          ensureDefaults: () => seedDefaults(defaultDschatChannelSeeds),
          postChannelMessage,
          postThreadReply,
          getChannelSettings,
          updateChannelSettings,
          toggleReaction
        })
      })
    )
}
