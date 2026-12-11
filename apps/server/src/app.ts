import { NodeHttpServer } from "@effect/platform-node"
import { devinAcpWorkerAgentNodeLayer } from "@dstag/devin-acp-worker"
import { WorkerScheduler } from "@dstag/worker-scheduler"
import type { WorkerAgent } from "@dstag/worker-scheduler"
import {
  Api,
  RouterControlPlane,
  RouterOrchestration,
  type RouterEvaluator,
  schemaSqlPaths,
  SqlAssignmentStore,
  CurrentWorkspaceUser,
  SqlRouterControlPlane,
  SqlRouterOrchestration,
  WorkspaceAuth,
  WorkspaceInternalError,
  WorkspaceNotFoundError,
  WorkspaceUnauthorizedError
} from "@dstag/control-plane"
import {
  DschatNotFoundError,
  DschatSource,
  WorkspaceProjection
} from "@dstag/dschat-source"
import { Context, Effect, Layer, Schedule } from "effect"
import { HttpEffect, HttpRouter, HttpServerRequest } from "effect/http"
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api"
import { SqlClient, type SqlError } from "effect/sql"
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { Pool } from "pg"
import { makeBetterAuth, type BetterAuthInstance } from "./auth.js"
import type { ServerConfig } from "./config.js"
import { sqlClientLayer } from "./database.js"
import { piDeepSeekRouterEvaluatorLayer } from "./DeepSeekRouterEvaluator.js"
import { localWorkerLayer } from "./LocalWorker.js"

class ServerAuth extends Context.Service<
  ServerAuth,
  { readonly auth?: BetterAuthInstance }
>()("dstag/server/ServerAuth") {}

const localWorkspaceUser = {
  id: "you",
  email: "local@dstag.dev",
  name: "Local User"
} as const

const splitStatements = (sqlText: string): ReadonlyArray<string> =>
  sqlText
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)

/**
 * Applies the idempotent SQL migrations to the connected database.
 *
 * The migration files contain only statement-terminating semicolons, so
 * splitting on `;` is safe and lets each statement run through the extended
 * query protocol. Files are applied in the order exported by the control-plane
 * package because later files depend on tables created by earlier files.
 */
export const runSchemaMigrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  for (const path of schemaSqlPaths) {
    const statements = splitStatements(readFileSync(path, "utf8"))
    for (const statement of statements) {
      yield* sql.unsafe(statement)
    }
  }
})

const provisionRouterSessions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const channels = yield* sql<{
    readonly id: string
    readonly alias: string
  }>`
    SELECT id::text AS id, alias FROM channels ORDER BY id
  `
  for (const channel of channels) {
    yield* sql`
      INSERT INTO agent_sessions (channel_id, alias, role, status)
      VALUES (
        ${channel.id}::bigint,
        ${`router-${channel.alias}`},
        'router',
        'idle'
      )
      ON CONFLICT (alias) DO NOTHING
    `
  }
})

const initialize = Effect.gen(function* () {
  yield* runSchemaMigrations
  const dschat = yield* DschatSource
  yield* dschat.ensureDefaults()
  yield* provisionRouterSessions
})

const serverAuthLayer = (config: ServerConfig) =>
  Layer.effect(
    ServerAuth,
    Effect.gen(function* () {
      const databaseUrl = config.databaseUrl
      if (databaseUrl === undefined) return ServerAuth.of({})

      const pool = yield* Effect.acquireRelease(
        Effect.sync(() => new Pool({ connectionString: databaseUrl })),
        (pool) => Effect.promise(() => pool.end())
      )
      const ephemeralSecret =
        config.betterAuth.secret ?? randomBytes(32).toString("base64")
      if (config.betterAuth.secret === undefined) {
        yield* Effect.logWarning(
          "BETTER_AUTH_SECRET is not configured; using a process-local development secret"
        )
      }
      return ServerAuth.of({
        auth: makeBetterAuth({
          pool,
          secret: ephemeralSecret,
          baseURL: config.betterAuth.baseURL,
          trustedOrigins: config.betterAuth.trustedOrigins,
          email: config.betterAuth.email,
          passkey: config.betterAuth.passkey
        })
      })
    })
  )

const workspaceAuthLayer = Layer.effect(
  WorkspaceAuth,
  Effect.gen(function* () {
    const serverAuth = yield* ServerAuth
    return WorkspaceAuth.of((httpEffect) =>
      Effect.gen(function* () {
        if (serverAuth.auth === undefined) {
          return yield* Effect.provideService(
            httpEffect,
            CurrentWorkspaceUser,
            localWorkspaceUser
          )
        }

        const auth = serverAuth.auth
        const request = yield* HttpServerRequest.HttpServerRequest
        const headers = new Headers(Object.entries(request.headers))
        const session = yield* Effect.tryPromise({
          try: () => auth.api.getSession({ headers }),
          catch: () =>
            new WorkspaceUnauthorizedError({
              detail: "The session could not be validated"
            })
        })
        if (session === null) {
          return yield* new WorkspaceUnauthorizedError({
            detail: "A valid DS Chat session is required"
          })
        }
        return yield* Effect.provideService(
          httpEffect,
          CurrentWorkspaceUser,
          session.user
        )
      })
    )
  })
)

/**
 * Optional dependency overrides used by tests and alternate deployments.
 *
 * Supplying `sqlLayer` reuses a caller-provided SQL client instead of opening a new database connection from `ServerConfig`; supplying `evaluatorLayer` or `workerLayer` overrides the default router evaluator or worker backend.
 */
export interface ServerDependencies {
  readonly sqlLayer?: Layer.Layer<SqlClient.SqlClient, SqlError.SqlError>
  readonly evaluatorLayer?: Layer.Layer<
    RouterEvaluator,
    never,
    SqlClient.SqlClient | RouterOrchestration
  >
  readonly workerLayer?: Layer.Layer<WorkerAgent>
}

/**
 * Builds the complete server layer for the supplied configuration.
 *
 * Wiring order: SQL client → dschat source/projection → router evaluator →
 * router control plane → assignment store → scheduler. The schema and seed
 * data initializer runs before the HTTP server and background daemons are
 * built. The default evaluator is the DeepSeek adapter and the default worker
 * is the simulated local worker, or the Devin worker when configured.
 */
export const makeServerLayer = (
  config: ServerConfig,
  dependencies: ServerDependencies = {}
) => {
  const SqlLive =
    dependencies.sqlLayer ??
    sqlClientLayer({
      databaseUrl: config.databaseUrl,
      pgliteDir: config.pgliteDir
    })

  const DschatSourceLive = DschatSource.layer.pipe(Layer.provide(SqlLive))
  const ProjectionLive = WorkspaceProjection.layer.pipe(Layer.provide(SqlLive))
  const EvaluatorInfrastructure = Layer.mergeAll(
    SqlLive,
    SqlRouterOrchestration.pipe(Layer.provide(SqlLive))
  )
  const EvaluatorLive =
    dependencies.evaluatorLayer !== undefined
      ? dependencies.evaluatorLayer.pipe(Layer.provide(EvaluatorInfrastructure))
      : piDeepSeekRouterEvaluatorLayer(config.journalDir).pipe(
          Layer.provide(SqlLive)
        )
  const ControlPlaneLive = SqlRouterControlPlane({
    policyVersion: config.routerPolicyVersion,
    isolateThreadFailures: true
  }).pipe(Layer.provide(EvaluatorLive), Layer.provide(SqlLive))
  const AssignmentStoreLive = SqlAssignmentStore.pipe(Layer.provide(SqlLive))
  const WorkerLive =
    dependencies.workerLayer ??
    (config.workerBackend === "devin-acp" && config.devinAcp !== undefined
      ? devinAcpWorkerAgentNodeLayer({
          model: config.devinAcp.model,
          ...(config.devinAcp.orgId !== undefined
            ? { orgId: config.devinAcp.orgId }
            : {})
        })
      : localWorkerLayer())
  const SchedulerLive = WorkerScheduler.layer({
    pollInterval: `${config.schedulerPollMs} millis`
  }).pipe(Layer.provide(WorkerLive), Layer.provide(AssignmentStoreLive))

  const InitLive = Layer.effectDiscard(initialize).pipe(
    Layer.provide(DschatSourceLive),
    Layer.provide(SqlLive)
  )

  const RouterDaemon = Layer.effectDiscard(
    Effect.gen(function* () {
      const controlPlane = yield* RouterControlPlane
      const sql = yield* SqlClient.SqlClient
      const tick = Effect.gen(function* () {
        const sessions = yield* sql<{
          readonly channel_id: string
          readonly id: string
        }>`
          SELECT channel_id::text, id::text
          FROM agent_sessions
          WHERE role = 'router' AND status IN ('idle', 'running', 'waiting')
          ORDER BY id
        `
        yield* Effect.forEach(
          sessions,
          (session) =>
            controlPlane
              .processUnevaluated({
                channelId: session.channel_id,
                routerSessionId: session.id
              })
              .pipe(
                Effect.catch((error) =>
                  Effect.logError("Router evaluation pass failed", {
                    channelId: session.channel_id,
                    routerSessionId: session.id,
                    error:
                      error instanceof Error ? error.message : String(error)
                  })
                )
              ),
          { concurrency: 1 }
        )
      })
      yield* tick.pipe(
        Effect.repeat(Schedule.spaced(`${config.routerPollMs} millis`)),
        Effect.forkScoped
      )
    })
  ).pipe(
    Layer.provide(ControlPlaneLive),
    Layer.provide(SqlLive),
    Layer.provide(InitLive)
  )

  const SchedulerDaemon = Layer.effectDiscard(
    Effect.gen(function* () {
      const scheduler = yield* WorkerScheduler
      yield* scheduler.run.pipe(Effect.forkScoped)
    })
  ).pipe(Layer.provide(SchedulerLive), Layer.provide(InitLive))

  const toWorkspaceError =
    (
      operation: string,
      resource: "channel" | "thread" | "conversationItem",
      resourceId: string
    ) =>
    (cause: unknown) =>
      cause instanceof DschatNotFoundError
        ? new WorkspaceNotFoundError({ resource, resourceId })
        : new WorkspaceInternalError({
            operation,
            detail: cause instanceof Error ? cause.message : String(cause)
          })

  const SystemApiHandlers = HttpApiBuilder.group(
    Api,
    "system",
    Effect.fn(function* (handlers) {
      const serverAuth = yield* ServerAuth
      return handlers.handleAll({
        health: () => Effect.void,
        authStatus: () =>
          Effect.succeed({ enabled: serverAuth.auth !== undefined })
      })
    })
  )

  const WorkspaceApiHandlers = HttpApiBuilder.group(
    Api,
    "workspace",
    Effect.fn(function* (handlers) {
      const projection = yield* WorkspaceProjection
      const dschat = yield* DschatSource
      return handlers
        .handle("workspace", () =>
          Effect.gen(function* () {
            const user = yield* CurrentWorkspaceUser
            return yield* projection.workspace({ userId: user.id })
          }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkspaceInternalError({
                  operation: "workspace",
                  detail: cause instanceof Error ? cause.message : String(cause)
                })
            )
          )
        )
        .handle("postChannelMessage", ({ params, payload }) =>
          Effect.gen(function* () {
            const user = yield* CurrentWorkspaceUser
            return yield* dschat.postChannelMessage({
              channelId: params.channelId,
              text: payload.text,
              actor: user.email
            })
          }).pipe(
            Effect.mapError(
              toWorkspaceError(
                "postChannelMessage",
                "channel",
                params.channelId
              )
            )
          )
        )
        .handle("postThreadReply", ({ params, payload }) =>
          Effect.gen(function* () {
            const user = yield* CurrentWorkspaceUser
            return yield* dschat.postThreadReply({
              threadId: params.threadId,
              text: payload.text,
              actor: user.email
            })
          }).pipe(
            Effect.mapError(
              toWorkspaceError("postThreadReply", "thread", params.threadId)
            )
          )
        )
        .handle("toggleReaction", ({ params, payload }) =>
          Effect.gen(function* () {
            const user = yield* CurrentWorkspaceUser
            return yield* dschat.toggleReaction({
              itemId: params.itemId,
              emoji: payload.emoji,
              userId: user.id
            })
          }).pipe(
            Effect.mapError(
              toWorkspaceError(
                "toggleReaction",
                "conversationItem",
                params.itemId
              )
            )
          )
        )
        .handle("getChannelSettings", ({ params }) =>
          dschat
            .getChannelSettings(params.channelId)
            .pipe(
              Effect.mapError(
                toWorkspaceError(
                  "getChannelSettings",
                  "channel",
                  params.channelId
                )
              )
            )
        )
        .handle("updateChannelSettings", ({ params, payload }) =>
          dschat
            .updateChannelSettings({
              channelId: params.channelId,
              patch: payload
            })
            .pipe(
              Effect.mapError(
                toWorkspaceError(
                  "updateChannelSettings",
                  "channel",
                  params.channelId
                )
              )
            )
        )
    })
  ).pipe(
    Layer.provide(workspaceAuthLayer),
    Layer.provide(ProjectionLive),
    Layer.provide(DschatSourceLive),
    Layer.provide(InitLive)
  )

  const ApiRoutes = HttpApiBuilder.layer(Api, {
    openapiPath: "/openapi.json"
  }).pipe(Layer.provide([SystemApiHandlers, WorkspaceApiHandlers]))

  const DocsRoute = HttpApiScalar.layer(Api, {
    path: "/docs"
  })

  const ServerAuthLive = serverAuthLayer(config)

  const AuthRoutes = Layer.unwrap(
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth
      if (serverAuth.auth === undefined) return Layer.empty
      return HttpRouter.add(
        "*",
        "/api/auth/*",
        HttpEffect.fromWebHandler(serverAuth.auth.handler)
      )
    })
  )

  const AllRoutes = Layer.mergeAll(
    ApiRoutes,
    DocsRoute,
    AuthRoutes,
    HttpRouter.cors({
      allowedOrigins: config.betterAuth.trustedOrigins,
      credentials: true
    })
  )

  const HttpServerLayer = HttpRouter.serve(AllRoutes).pipe(
    Layer.provideMerge(
      NodeHttpServer.layer(createServer, { port: config.port })
    ),
    Layer.provide(ServerAuthLive),
    Layer.provide(InitLive)
  )

  return Layer.mergeAll(HttpServerLayer, RouterDaemon, SchedulerDaemon)
}
