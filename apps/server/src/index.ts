import { NodeRuntime } from "@effect/platform-node"
import { Layer } from "effect"
import { makeServerLayer } from "./app.js"
import { loadDotEnv, loadServerConfig } from "./config.js"

loadDotEnv()

Layer.launch(makeServerLayer(loadServerConfig())).pipe(NodeRuntime.runMain)
