import { HttpApi, OpenApi } from "effect/http-api"
import { SystemApi } from "./System.js"
import { WorkspaceApi } from "./Workspace.js"

export class Api extends HttpApi.make("dstag-api")
  .add(SystemApi)
  .add(WorkspaceApi)
  .annotateMerge(
    OpenApi.annotations({
      title: "Ds Tag API"
    })
  ) {}
