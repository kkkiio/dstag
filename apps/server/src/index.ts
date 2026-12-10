import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Api } from "@ds-tag/control-plane"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api"
import { createServer } from "node:http"

const SystemApiHandlers = HttpApiBuilder.group(
  Api,
  "system",
  Effect.fn(function* (handlers) {
    return handlers.handleAll({
      health: () => Effect.void
    })
  })
)

const ApiRoutes = HttpApiBuilder.layer(Api, {
  openapiPath: "/openapi.json"
}).pipe(Layer.provide([SystemApiHandlers]))

const DocsRoute = HttpApiScalar.layer(Api, {
  path: "/docs"
})

const AllRoutes = Layer.mergeAll(ApiRoutes, DocsRoute)

const HttpServerLayer = HttpRouter.serve(AllRoutes).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: 3000 }))
)

Layer.launch(HttpServerLayer).pipe(NodeRuntime.runMain)
