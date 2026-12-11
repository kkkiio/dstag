import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"

/** Authentication mode exposed before login so dschat can choose its startup flow. */
export const AuthStatusDto = Schema.Struct({
  enabled: Schema.Boolean
})
export type AuthStatusDto = typeof AuthStatusDto.Type

export class SystemApi extends HttpApiGroup.make("system", {
  topLevel: true
})
  .add(
    HttpApiEndpoint.get("health", "/health", {
      success: HttpApiSchema.NoContent
    })
  )
  .add(
    HttpApiEndpoint.get("authStatus", "/api/auth-status", {
      success: AuthStatusDto
    })
  ) {}
