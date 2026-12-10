import { HttpApi, OpenApi } from "effect/http-api"
import { SystemApi } from "./System.js"

export class Api extends HttpApi.make("ds-tag-api")
  .add(SystemApi)
  .annotateMerge(
    OpenApi.annotations({
      title: "Ds Tag API"
    })
  ) {}
