import { NodeHttpServer } from "@effect/platform-node"
import {
  devinAcpWorkerAgentNodeLayer,
  devinWorkerAgentLayer
} from "@ds-tag/agents-devin"
import { piRouterAgentLayer } from "@ds-tag/agents-router"
import { AgentsScheduler } from "@ds-tag/agents-scheduler"
import type { WorkerAgent } from "@ds-tag/agents-scheduler"
import {
  Api,
  RouterControlPlane,
  type RouterEvaluator,
  schemaSqlPath,
  SqlAssignmentStore,
  SqlRouterControlPlane,
  WorkspaceInternalError,
  WorkspaceNotFoundError
} from "@ds-tag/control-plane"
import {
  WebNotFoundError,
  WebSource,
  WorkspaceProjection
} from "@ds-tag/source-web"
import { Effect, Layer, Schedule } from "effect"
import { HttpRouter } from "effect/http"
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api"
import { SqlClient } from "effect/sql"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import type { ServerConfig } from "./config.js"
import { sqlClientLayer } from "./database.js"
import { deepSeekRouterEvaluatorLayer } from "./DeepSeekRouterEvaluator.js"
import { localWorkerLayer } from "./LocalWorker.js"

const splitStatements = (sqlText: string): ReadonlyArray<string> =>
  sqlText
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)

/**
 * Applies the idempotent control-plane schema to the connected database.
 *
 * `schema.sql` contains only statement-terminating semicolons, so splitting on
 * `;` is safe and lets each statement run through the extended query protocol.
 */
export const runSchemaMigrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const statements = splitStatements(readFileSync(schemaSqlPath, "utf8"))
  for (const statement of statements) {
    yield* sql.unsafe(statement)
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
  const web = yield* WebSource
  yield* web.ensureDefaults()
  yield* provisionRouterSessions
})

/** Optional dependency overrides used by tests and alternate deployments. */
export interface ServerDependencies {
  readonly evaluatorLayer?: Layer.Layer<
    RouterEvaluator,
    never,
    SqlClient.SqlClient
  >
  readonly workerLayer?: Layer.Layer<WorkerAgent>
}

/**
 * Builds the complete server layer for the supplied configuration.
 *
 * Wiring order: SQL client → web source/projection → router evaluator →
 * router control plane → assignment store → scheduler. The schema and seed
 * data initializer runs before the HTTP server and background daemons are
 * built. The default evaluator is the DeepSeek adapter and the default worker
 * is the simulated local worker, or the Devin worker when configured.
 */
export const makeServerLayer = (
  config: ServerConfig,
  dependencies: ServerDependencies = {}
) => {
  const SqlLive = sqlClientLayer({
    databaseUrl: config.databaseUrl,
    pgliteDir: config.pgliteDir
  })

  const WebSourceLive = WebSource.layer.pipe(Layer.provide(SqlLive))
  const ProjectionLive = WorkspaceProjection.layer.pipe(Layer.provide(SqlLive))
  const EvaluatorLive =
    dependencies.evaluatorLayer !== undefined
      ? dependencies.evaluatorLayer.pipe(Layer.provide(SqlLive))
      : deepSeekRouterEvaluatorLayer.pipe(
          Layer.provide(piRouterAgentLayer(config.journalDir)),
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
      : config.workerBackend === "devin" && config.devin !== undefined
        ? devinWorkerAgentLayer({
            apiKey: config.devin.apiKey,
            orgId: config.devin.orgId
          })
        : localWorkerLayer())
  const SchedulerLive = AgentsScheduler.layer({
    pollInterval: `${config.schedulerPollMs} millis`
  }).pipe(Layer.provide(WorkerLive), Layer.provide(AssignmentStoreLive))

  const InitLive = Layer.effectDiscard(initialize).pipe(
    Layer.provide(WebSourceLive),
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
      const scheduler = yield* AgentsScheduler
      yield* scheduler.run.pipe(Effect.forkScoped)
    })
  ).pipe(Layer.provide(SchedulerLive), Layer.provide(InitLive))

  const toWorkspaceError =
    (operation: string, resource: "channel" | "thread", resourceId: string) =>
    (cause: unknown) =>
      cause instanceof WebNotFoundError
        ? new WorkspaceNotFoundError({ resource, resourceId })
        : new WorkspaceInternalError({
            operation,
            detail: cause instanceof Error ? cause.message : String(cause)
          })

  const SystemApiHandlers = HttpApiBuilder.group(
    Api,
    "system",
    Effect.fn(function* (handlers) {
      return handlers.handleAll({
        health: () => Effect.void
      })
    })
  )

  const WorkspaceApiHandlers = HttpApiBuilder.group(
    Api,
    "workspace",
    Effect.fn(function* (handlers) {
      const projection = yield* WorkspaceProjection
      const web = yield* WebSource
      return handlers
        .handle("workspace", () =>
          projection.workspace().pipe(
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
          web
            .postChannelMessage({
              channelId: params.channelId,
              text: payload.text
            })
            .pipe(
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
          web
            .postThreadReply({ threadId: params.threadId, text: payload.text })
            .pipe(
              Effect.mapError(
                toWorkspaceError("postThreadReply", "thread", params.threadId)
              )
            )
        )
    })
  ).pipe(
    Layer.provide(ProjectionLive),
    Layer.provide(WebSourceLive),
    Layer.provide(InitLive)
  )

  const ApiRoutes = HttpApiBuilder.layer(Api, {
    openapiPath: "/openapi.json"
  }).pipe(Layer.provide([SystemApiHandlers, WorkspaceApiHandlers]))

  const DocsRoute = HttpApiScalar.layer(Api, {
    path: "/docs"
  })

  const AllRoutes = Layer.mergeAll(ApiRoutes, DocsRoute, HttpRouter.cors())

  const HttpServerLayer = HttpRouter.serve(AllRoutes).pipe(
    Layer.provideMerge(
      NodeHttpServer.layer(createServer, { port: config.port })
    ),
    Layer.provide(InitLive)
  )

  return Layer.mergeAll(HttpServerLayer, RouterDaemon, SchedulerDaemon)
}
