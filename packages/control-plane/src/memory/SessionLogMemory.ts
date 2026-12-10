import { Context, DateTime, Effect, Layer, Result, Schema } from "effect"
import { Base64Url } from "effect/encoding"
import { SqlClient } from "effect/sql"
import {
  AgentRole,
  AgentSessionStatus,
  DatabaseId,
  SessionLogEntryType,
  type SessionLog
} from "../domain/Runtime.js"
import {
  DatabaseBigIntId,
  SessionLogRow,
  sessionLogFromRow
} from "../persistence/Rows.js"

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

/**
 * Validates one Pi-aligned entry accepted for projection into `session_logs`.
 *
 * `entryAt` is the entry timestamp as an ISO timestamp string. When omitted,
 * PostgreSQL uses its insertion time. `truncation` is required whenever
 * `truncated` is true so consumers can distinguish a policy projection from
 * exact runtime journal content.
 */
export const AppendSessionLogEntryInput = Schema.Struct({
  sequence: PositiveInt,
  entryId: Schema.NonEmptyString,
  parentEntryId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  entryType: SessionLogEntryType,
  customType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  role: Schema.optionalKey(Schema.NullOr(Schema.String)),
  content: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rawData: Schema.JsonObject,
  truncated: Schema.optionalKey(Schema.Boolean),
  truncation: Schema.optionalKey(Schema.NullOr(Schema.JsonObject)),
  entryAt: Schema.optionalKey(Schema.String)
})
export type AppendSessionLogEntryInput = typeof AppendSessionLogEntryInput.Type

/** Validates one idempotent batch append request. */
export const AppendSessionLogEntriesInput = Schema.Struct({
  sessionId: DatabaseId,
  entries: Schema.Array(AppendSessionLogEntryInput)
})
export type AppendSessionLogEntriesInput =
  typeof AppendSessionLogEntriesInput.Type

/** Validates filters and cursor pagination input for `list_sessions`. */
export const ListSessionsInput = Schema.Struct({
  channelId: Schema.optionalKey(DatabaseId),
  agentId: Schema.optionalKey(DatabaseId),
  role: Schema.optionalKey(AgentRole),
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(PositiveInt)
})
export type ListSessionsInput = typeof ListSessionsInput.Type

/** Validates fixed full-text search input for `search_logs`. */
export const SearchLogsInput = Schema.Struct({
  query: Schema.NonEmptyString,
  sessionId: Schema.optionalKey(DatabaseId),
  entryAtFrom: Schema.optionalKey(Schema.String),
  entryAtTo: Schema.optionalKey(Schema.String),
  sequenceFrom: Schema.optionalKey(PositiveInt),
  sequenceTo: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(PositiveInt)
})
export type SearchLogsInput = typeof SearchLogsInput.Type

/** Validates sequence-window input for `read_logs`. */
export const ReadLogsInput = Schema.Struct({
  sessionId: DatabaseId,
  sequenceFrom: Schema.optionalKey(PositiveInt),
  sequenceTo: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(PositiveInt)
})
export type ReadLogsInput = typeof ReadLogsInput.Type

/** Explicit result-limit and projection policy for the memory service. */
export interface SessionLogMemoryConfig {
  readonly appendMaxEntries: number
  readonly listDefaultLimit: number
  readonly listMaxLimit: number
  readonly searchDefaultLimit: number
  readonly searchMaxLimit: number
  readonly readDefaultLimit: number
  readonly readMaxLimit: number
  readonly listPreviewMaxChars: number
}

/** Default memory service policy caps; every value can be overridden on the layer. */
export const defaultSessionLogMemoryConfig: SessionLogMemoryConfig = {
  appendMaxEntries: 500,
  listDefaultLimit: 20,
  listMaxLimit: 100,
  searchDefaultLimit: 20,
  searchMaxLimit: 100,
  readDefaultLimit: 50,
  readMaxLimit: 200,
  listPreviewMaxChars: 240
}

/** Partial policy overrides accepted by the configured memory layer. */
export type SessionLogMemoryConfigInput = Partial<SessionLogMemoryConfig>

/** Result of one idempotent append batch. */
export interface AppendSessionLogEntriesResult {
  readonly insertedEntryIds: ReadonlyArray<string>
  readonly existingEntryIds: ReadonlyArray<string>
  readonly insertedCount: number
  readonly existingCount: number
  readonly maxEntries: number
}

/** Summary row returned by the fixed `list_sessions` memory operation. */
export interface SessionLogSessionSummary {
  readonly sessionId: string
  readonly agentId: string
  readonly channelId: string
  readonly agentAlias: string
  readonly sessionAlias: string
  readonly role: typeof AgentRole.Type
  readonly status: typeof AgentSessionStatus.Type
  readonly summary: string | null
  readonly entryCount: number
  readonly firstEntryAt: DateTime.Utc | null
  readonly lastEntryAt: DateTime.Utc | null
  readonly activityAt: DateTime.Utc
  readonly latestPreview: string | null
  readonly latestPreviewTruncated: boolean
  readonly createdAt: DateTime.Utc
  readonly updatedAt: DateTime.Utc
  readonly endedAt: DateTime.Utc | null
}

/** Page returned by the fixed `list_sessions` memory operation. */
export interface ListSessionsResult {
  readonly sessions: ReadonlyArray<SessionLogSessionSummary>
  readonly nextCursor: string | null
  readonly limit: number
  readonly maxLimit: number
  readonly limitCapped: boolean
  readonly previewMaxChars: number
}

/** One full-text search hit with its PostgreSQL rank. */
export interface SessionLogSearchHit extends SessionLog {
  readonly rank: number
}

/** Result returned by the fixed `search_logs` memory operation. */
export interface SearchLogsResult {
  readonly entries: ReadonlyArray<SessionLogSearchHit>
  readonly hasMore: boolean
  readonly limit: number
  readonly maxLimit: number
  readonly limitCapped: boolean
}

/** Result returned by the fixed `read_logs` memory operation. */
export interface ReadLogsResult {
  readonly entries: ReadonlyArray<SessionLog>
  readonly hasMore: boolean
  readonly limit: number
  readonly maxLimit: number
  readonly limitCapped: boolean
}

/** A memory projection, validation, cursor, or storage failure. */
export class SessionLogMemoryError extends Schema.TaggedError<SessionLogMemoryError>()(
  "SessionLogMemoryError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const memoryError = (operation: string) => (cause: unknown) =>
  cause instanceof SessionLogMemoryError
    ? cause
    : new SessionLogMemoryError({
        operation,
        message: cause instanceof Error ? cause.message : String(cause),
        cause
      })

const CursorPayload = Schema.Struct({
  activityAt: Schema.String,
  sessionId: DatabaseId
})

const SessionSummaryRow = Schema.Struct({
  session_id: DatabaseBigIntId,
  agent_id: DatabaseBigIntId,
  channel_id: DatabaseBigIntId,
  agent_alias: Schema.String,
  session_alias: Schema.String,
  role: AgentRole,
  status: AgentSessionStatus,
  summary: Schema.NullOr(Schema.String),
  entry_count: Schema.Int,
  first_entry_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  last_entry_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  activity_at: Schema.DateTimeUtcFromDate,
  latest_preview: Schema.NullOr(Schema.String),
  latest_preview_truncated: Schema.Boolean,
  created_at: Schema.DateTimeUtcFromDate,
  updated_at: Schema.DateTimeUtcFromDate,
  ended_at: Schema.NullOr(Schema.DateTimeUtcFromDate)
})

const SessionLogSearchRow = Schema.Struct({
  ...SessionLogRow.fields,
  rank: Schema.Number
})

const encodeCursor = (activityAt: DateTime.Utc, sessionId: string): string =>
  Base64Url.encode(
    JSON.stringify({
      activityAt: DateTime.formatIso(activityAt),
      sessionId
    })
  )

const decodeCursor = (cursor: string) => {
  const text = Base64Url.decodeString(cursor)
  if (!Result.isSuccess(text)) return null
  try {
    const decoded = Schema.decodeUnknownResult(CursorPayload)(
      JSON.parse(text.success)
    )
    return Result.isSuccess(decoded) ? decoded.success : null
  } catch {
    return null
  }
}

const resolveLimit = (
  requested: number | undefined,
  defaultLimit: number,
  maxLimit: number
) => ({
  value: Math.min(requested ?? defaultLimit, maxLimit),
  capped: requested !== undefined && requested > maxLimit
})

const nullableJsonText = (value: Schema.JsonObject | null | undefined) =>
  value === null || value === undefined ? null : JSON.stringify(value)

const summaryFromRow = (
  row: typeof SessionSummaryRow.Type
): SessionLogSessionSummary => ({
  sessionId: row.session_id.toString(),
  agentId: row.agent_id.toString(),
  channelId: row.channel_id.toString(),
  agentAlias: row.agent_alias,
  sessionAlias: row.session_alias,
  role: row.role,
  status: row.status,
  summary: row.summary,
  entryCount: row.entry_count,
  firstEntryAt: row.first_entry_at,
  lastEntryAt: row.last_entry_at,
  activityAt: row.activity_at,
  latestPreview: row.latest_preview,
  latestPreviewTruncated: row.latest_preview_truncated,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  endedAt: row.ended_at
})

const sessionLogSelect = `
  id,
  session_id,
  sequence,
  entry_id,
  parent_entry_id,
  entry_type,
  custom_type,
  role,
  content,
  raw_data,
  truncated,
  truncation,
  entry_at,
  created_at
`

const makeLayer = (configInput: SessionLogMemoryConfigInput) => {
  const config: SessionLogMemoryConfig = {
    ...defaultSessionLogMemoryConfig,
    ...configInput
  }

  return Layer.suspend(() =>
    Layer.effect(
      SessionLogMemory,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient

        const decodeWith = <A>(
          schema: Schema.Decoder<A, never>,
          operation: string,
          input: unknown
        ): Effect.Effect<A, SessionLogMemoryError> =>
          Schema.decodeUnknownEffect(schema)(input).pipe(
            Effect.mapError(memoryError(operation))
          )

        const validateAppendEntry = Effect.fnUntraced(function* (
          entry: AppendSessionLogEntryInput
        ) {
          const custom =
            entry.entryType === "custom" || entry.entryType === "custom_message"
          const customType = entry.customType ?? null
          if (custom && customType === null) {
            return yield* new SessionLogMemoryError({
              operation: "appendEntries",
              message: `${entry.entryType} entry ${entry.entryId} requires customType`
            })
          }
          if (!custom && customType !== null) {
            return yield* new SessionLogMemoryError({
              operation: "appendEntries",
              message: `${entry.entryType} entry ${entry.entryId} must not set customType`
            })
          }
          if ((entry.truncated ?? false) && entry.truncation == null) {
            return yield* new SessionLogMemoryError({
              operation: "appendEntries",
              message: `Truncated entry ${entry.entryId} requires truncation metadata`
            })
          }
        })

        const existingEntryMatches = (
          sessionId: string,
          entry: AppendSessionLogEntryInput
        ) =>
          sql<{ readonly matches: boolean }>`
          SELECT (
            sequence = ${entry.sequence}
            AND parent_entry_id IS NOT DISTINCT FROM ${entry.parentEntryId ?? null}::text
            AND entry_type = ${entry.entryType}
            AND custom_type IS NOT DISTINCT FROM ${entry.customType ?? null}::text
            AND role IS NOT DISTINCT FROM ${entry.role ?? null}::text
            AND content IS NOT DISTINCT FROM ${entry.content ?? null}::text
            AND raw_data = ${JSON.stringify(entry.rawData)}::jsonb
            AND truncated = ${entry.truncated ?? false}
            AND truncation IS NOT DISTINCT FROM ${nullableJsonText(entry.truncation ?? null)}::jsonb
            AND (${entry.entryAt ?? null}::timestamptz IS NULL OR entry_at = ${entry.entryAt ?? null}::timestamptz)
          ) AS matches
          FROM session_logs
          WHERE session_id = ${sessionId}::bigint
            AND entry_id = ${entry.entryId}
        `

        const appendEntries = Effect.fn("SessionLogMemory.appendEntries")(
          function* (input: AppendSessionLogEntriesInput) {
            const decoded = yield* decodeWith(
              AppendSessionLogEntriesInput,
              "appendEntries",
              input
            )
            if (decoded.entries.length > config.appendMaxEntries) {
              return yield* new SessionLogMemoryError({
                operation: "appendEntries",
                message: `Append batch has ${decoded.entries.length} entries; the configured maximum is ${config.appendMaxEntries}`
              })
            }

            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const insertedEntryIds: Array<string> = []
                const existingEntryIds: Array<string> = []

                for (const entry of decoded.entries) {
                  yield* validateAppendEntry(entry)
                  const inserted = yield* sql<{ readonly id: string }>`
                  INSERT INTO session_logs (
                    session_id,
                    sequence,
                    entry_id,
                    parent_entry_id,
                    entry_type,
                    custom_type,
                    role,
                    content,
                    raw_data,
                    truncated,
                    truncation,
                    entry_at
                  ) VALUES (
                    ${decoded.sessionId}::bigint,
                    ${entry.sequence},
                    ${entry.entryId},
                    ${entry.parentEntryId ?? null},
                    ${entry.entryType},
                    ${entry.customType ?? null},
                    ${entry.role ?? null},
                    ${entry.content ?? null},
                    ${JSON.stringify(entry.rawData)}::jsonb,
                    ${entry.truncated ?? false},
                    ${nullableJsonText(entry.truncation ?? null)}::jsonb,
                    COALESCE(${entry.entryAt ?? null}::timestamptz, NOW())
                  )
                  ON CONFLICT (session_id, entry_id) DO NOTHING
                  RETURNING id::text AS id
                `

                  if (inserted.length > 0) {
                    insertedEntryIds.push(entry.entryId)
                    continue
                  }

                  const existing = yield* existingEntryMatches(
                    decoded.sessionId,
                    entry
                  )
                  if (existing[0]?.matches !== true) {
                    return yield* new SessionLogMemoryError({
                      operation: "appendEntries",
                      message: `Entry ${entry.entryId} already exists in session ${decoded.sessionId} with different content`
                    })
                  }
                  existingEntryIds.push(entry.entryId)
                }

                return {
                  insertedEntryIds,
                  existingEntryIds,
                  insertedCount: insertedEntryIds.length,
                  existingCount: existingEntryIds.length,
                  maxEntries: config.appendMaxEntries
                } satisfies AppendSessionLogEntriesResult
              })
            )
          },
          Effect.mapError(memoryError("appendEntries"))
        )

        const appendEntry = Effect.fn("SessionLogMemory.appendEntry")(
          (input: {
            readonly sessionId: string
            readonly entry: AppendSessionLogEntryInput
          }) =>
            appendEntries({
              sessionId: input.sessionId,
              entries: [input.entry]
            }),
          Effect.mapError(memoryError("appendEntry"))
        )

        const listSessions = Effect.fn("SessionLogMemory.listSessions")(
          function* (input?: ListSessionsInput) {
            const decoded = yield* decodeWith(
              ListSessionsInput,
              "listSessions",
              input ?? {}
            )
            const limit = resolveLimit(
              decoded.limit,
              config.listDefaultLimit,
              config.listMaxLimit
            )
            const cursorPayload =
              decoded.cursor === undefined ? null : decodeCursor(decoded.cursor)
            if (decoded.cursor !== undefined && cursorPayload === null) {
              return yield* new SessionLogMemoryError({
                operation: "listSessions",
                message: "The list_sessions cursor is invalid"
              })
            }

            const channelId = decoded.channelId ?? null
            const agentId = decoded.agentId ?? null
            const role = decoded.role ?? null
            const cursorActivityAt = cursorPayload?.activityAt ?? null
            const cursorSessionId = cursorPayload?.sessionId ?? null
            const rows = yield* sql`
            SELECT
              s.session_id,
              s.agent_id,
              s.channel_id,
              s.agent_alias,
              s.session_alias,
              s.role,
              s.status,
              s.summary,
              s.entry_count,
              s.first_entry_at,
              s.last_entry_at,
              s.activity_at,
              CASE
                WHEN s.latest_content IS NULL THEN NULL
                ELSE LEFT(s.latest_content, ${config.listPreviewMaxChars})
              END AS latest_preview,
              (
                LENGTH(COALESCE(s.latest_content, '')) > ${config.listPreviewMaxChars}
                OR COALESCE(s.latest_truncated, FALSE)
              ) AS latest_preview_truncated,
              s.created_at,
              s.updated_at,
              s.ended_at
            FROM session_log_session_summaries s
            WHERE (${channelId}::bigint IS NULL OR s.channel_id = ${channelId}::bigint)
              AND (${agentId}::bigint IS NULL OR s.agent_id = ${agentId}::bigint)
              AND (${role}::text IS NULL OR s.role = ${role}::text)
              AND (
                ${cursorActivityAt}::timestamptz IS NULL
                OR date_trunc('milliseconds', s.activity_at) < ${cursorActivityAt}::timestamptz
                OR (
                  date_trunc('milliseconds', s.activity_at) = ${cursorActivityAt}::timestamptz
                  AND s.session_id < ${cursorSessionId}::bigint
                )
              )
            ORDER BY date_trunc('milliseconds', s.activity_at) DESC, s.session_id DESC
            LIMIT ${limit.value + 1}
          `
            const decodedRows = yield* Effect.forEach(rows, (row) =>
              Schema.decodeUnknownEffect(SessionSummaryRow)(row)
            )
            const pageRows = decodedRows.slice(0, limit.value)
            const sessions = pageRows.map(summaryFromRow)
            const hasMore = decodedRows.length > limit.value
            const last = pageRows[pageRows.length - 1]

            return {
              sessions,
              nextCursor:
                hasMore && last !== undefined
                  ? encodeCursor(last.activity_at, last.session_id.toString())
                  : null,
              limit: limit.value,
              maxLimit: config.listMaxLimit,
              limitCapped: limit.capped,
              previewMaxChars: config.listPreviewMaxChars
            } satisfies ListSessionsResult
          },
          Effect.mapError(memoryError("listSessions"))
        )

        const searchLogs = Effect.fn("SessionLogMemory.searchLogs")(
          function* (input: SearchLogsInput) {
            const decoded = yield* decodeWith(
              SearchLogsInput,
              "searchLogs",
              input
            )
            if (decoded.query.trim().length === 0) {
              return yield* new SessionLogMemoryError({
                operation: "searchLogs",
                message: "search_logs query must contain non-whitespace text"
              })
            }
            const limit = resolveLimit(
              decoded.limit,
              config.searchDefaultLimit,
              config.searchMaxLimit
            )
            const sessionId = decoded.sessionId ?? null
            const entryAtFrom = decoded.entryAtFrom ?? null
            const entryAtTo = decoded.entryAtTo ?? null
            const sequenceFrom = decoded.sequenceFrom ?? null
            const sequenceTo = decoded.sequenceTo ?? null
            const rows = yield* sql`
            SELECT
              ${sql.literal(sessionLogSelect)},
              ts_rank(
                to_tsvector('english', COALESCE(content, '')),
                plainto_tsquery('english', ${decoded.query})
              ) AS rank
            FROM session_logs
            WHERE to_tsvector('english', COALESCE(content, '')) @@ plainto_tsquery('english', ${decoded.query})
              AND (${sessionId}::bigint IS NULL OR session_id = ${sessionId}::bigint)
              AND (${entryAtFrom}::timestamptz IS NULL OR entry_at >= ${entryAtFrom}::timestamptz)
              AND (${entryAtTo}::timestamptz IS NULL OR entry_at <= ${entryAtTo}::timestamptz)
              AND (${sequenceFrom}::integer IS NULL OR sequence >= ${sequenceFrom}::integer)
              AND (${sequenceTo}::integer IS NULL OR sequence <= ${sequenceTo}::integer)
            ORDER BY rank DESC, entry_at DESC, session_id DESC, sequence DESC
            LIMIT ${limit.value + 1}
          `
            const decodedRows = yield* Effect.forEach(rows, (row) =>
              Schema.decodeUnknownEffect(SessionLogSearchRow)(row)
            )
            const pageRows = decodedRows.slice(0, limit.value)
            const entries = pageRows.map((row) => ({
              ...sessionLogFromRow(row),
              rank: row.rank
            }))

            return {
              entries,
              hasMore: decodedRows.length > limit.value,
              limit: limit.value,
              maxLimit: config.searchMaxLimit,
              limitCapped: limit.capped
            } satisfies SearchLogsResult
          },
          Effect.mapError(memoryError("searchLogs"))
        )

        const readLogs = Effect.fn("SessionLogMemory.readLogs")(
          function* (input: ReadLogsInput) {
            const decoded = yield* decodeWith(ReadLogsInput, "readLogs", input)
            const limit = resolveLimit(
              decoded.limit,
              config.readDefaultLimit,
              config.readMaxLimit
            )
            const sequenceFrom = decoded.sequenceFrom ?? null
            const sequenceTo = decoded.sequenceTo ?? null
            const rows = yield* sql`
            SELECT ${sql.literal(sessionLogSelect)}
            FROM session_logs
            WHERE session_id = ${decoded.sessionId}::bigint
              AND (${sequenceFrom}::integer IS NULL OR sequence >= ${sequenceFrom}::integer)
              AND (${sequenceTo}::integer IS NULL OR sequence <= ${sequenceTo}::integer)
            ORDER BY sequence ASC
            LIMIT ${limit.value + 1}
          `
            const decodedRows = yield* Effect.forEach(rows, (row) =>
              Schema.decodeUnknownEffect(SessionLogRow)(row)
            )
            const entries = decodedRows
              .slice(0, limit.value)
              .map(sessionLogFromRow)

            return {
              entries,
              hasMore: decodedRows.length > limit.value,
              limit: limit.value,
              maxLimit: config.readMaxLimit,
              limitCapped: limit.capped
            } satisfies ReadLogsResult
          },
          Effect.mapError(memoryError("readLogs"))
        )

        return SessionLogMemory.of({
          appendEntries,
          appendEntry,
          listSessions,
          searchLogs,
          readLogs
        })
      })
    )
  )
}

/**
 * Effect service for the searchable PostgreSQL SessionLogs memory projection.
 *
 * The service exposes only fixed parameterized operations: idempotent append,
 * `list_sessions`, PostgreSQL full-text `search_logs`, and sequence-window
 * `read_logs`. It never executes caller-supplied SQL and never injects memory
 * into a model context automatically. Result limits are clamped to the
 * configured maximums and every result repeats the effective limit policy.
 */
export class SessionLogMemory extends Context.Service<
  SessionLogMemory,
  {
    appendEntries(
      input: AppendSessionLogEntriesInput
    ): Effect.Effect<AppendSessionLogEntriesResult, SessionLogMemoryError>
    appendEntry(input: {
      readonly sessionId: string
      readonly entry: AppendSessionLogEntryInput
    }): Effect.Effect<AppendSessionLogEntriesResult, SessionLogMemoryError>
    listSessions(
      input?: ListSessionsInput
    ): Effect.Effect<ListSessionsResult, SessionLogMemoryError>
    searchLogs(
      input: SearchLogsInput
    ): Effect.Effect<SearchLogsResult, SessionLogMemoryError>
    readLogs(
      input: ReadLogsInput
    ): Effect.Effect<ReadLogsResult, SessionLogMemoryError>
  }
>()("ds-tag/control-plane/SessionLogMemory") {
  /** Uses `defaultSessionLogMemoryConfig`. */
  static readonly layer: Layer.Layer<
    SessionLogMemory,
    never,
    SqlClient.SqlClient
  > = makeLayer({})

  /** Builds a layer with explicit policy overrides. */
  static readonly configuredLayer = (
    config: SessionLogMemoryConfigInput
  ): Layer.Layer<SessionLogMemory, never, SqlClient.SqlClient> =>
    makeLayer(config)
}
