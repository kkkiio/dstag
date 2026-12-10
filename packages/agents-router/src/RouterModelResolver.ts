import { createModels } from "@earendil-works/pi-ai"
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek"
import { Context, Effect, Layer, Schema } from "effect"
import type { RuntimeModelBinding } from "./RuntimeSession.js"

/** Input selecting one catalog model by provider and model id. */
export interface ResolveRouterModelInput {
  readonly provider: string
  readonly modelId: string
}

/** The first production model supported by the Router runtime. */
export const productionRouterModel = {
  provider: "deepseek",
  modelId: "deepseek-flash"
} as const

/** A model catalog resolution failure. */
export class RouterModelResolutionError extends Schema.TaggedError<RouterModelResolutionError>()(
  "RouterModelResolutionError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

/**
 * Effect service resolving Router model bindings.
 *
 * The production layer registers pi-ai's DeepSeek provider. DeepSeek reads its
 * API key from `DEEPSEEK_API_KEY` when a request is made; resolution itself
 * performs no network request. Missing or invalid credentials are represented
 * by pi-ai as assistant error stream events at prompt time.
 */
export class RouterModelResolver extends Context.Service<
  RouterModelResolver,
  {
    resolve(
      input: ResolveRouterModelInput
    ): Effect.Effect<RuntimeModelBinding, RouterModelResolutionError>
  }
>()("ds-tag/agents-router/RouterModelResolver") {
  /** Resolves models from pi-ai provider catalogs without contacting provider APIs. */
  static readonly layer: Layer.Layer<RouterModelResolver> = Layer.effect(
    RouterModelResolver,
    Effect.sync(() => {
      const models = createModels()
      models.setProvider(deepseekProvider())
      return RouterModelResolver.of({
        resolve: Effect.fn("RouterModelResolver.resolve")((input) =>
          Effect.try({
            try: () => {
              const model = models.getModel(input.provider, input.modelId)
              if (model === undefined) {
                throw new Error(
                  `Model not found in registered pi-ai catalog: ${input.provider}/${input.modelId}`
                )
              }
              return {
                model,
                streamFn: (streamModel, context, options) =>
                  models.streamSimple(streamModel, context, options)
              } satisfies RuntimeModelBinding
            },
            catch: (cause) =>
              new RouterModelResolutionError({
                operation: "resolve",
                message: cause instanceof Error ? cause.message : String(cause),
                cause
              })
          })
        )
      })
    })
  )
}
