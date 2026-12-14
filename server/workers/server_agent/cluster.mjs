import { readFileSync } from "node:fs"
import { get } from "node:https"

const api = {
  nodes: "/api/v1/nodes",
  pods: "/api/v1/pods",
  deployments: "/apis/apps/v1/deployments",
  statefulsets: "/apis/apps/v1/statefulsets",
  daemonsets: "/apis/apps/v1/daemonsets",
  usage: "/apis/metrics.k8s.io/v1beta1/nodes"
}

export function summary({ metadata, status, spec, usage }) {
  const { name, namespace } = metadata
  const resources = ({ cpu, memory, pods } = {}) => ({ cpu, memory, pods })
  if (usage) return { name, usage: resources(usage) }
  const ready = status?.conditions?.find((c) => c.type === "Ready")
  return {
    name,
    namespace,
    phase: status?.phase,
    ready: ready?.status,
    node: spec?.nodeName,
    capacity: resources(status?.capacity),
    allocatable: resources(status?.allocatable),
    replicas: spec?.replicas ?? status?.desiredNumberScheduled,
    readyReplicas: status?.readyReplicas ?? status?.numberReady,
    containers: status?.containerStatuses?.map((c) => ({
      name: c.name,
      ready: c.ready,
      restarts: c.restartCount,
      reason: c.state?.waiting?.reason ?? c.state?.terminated?.reason
    }))
  }
}

export default function cluster(pi) {
  pi.registerTool({
    name: "cluster_status",
    label: "Cluster status",
    description:
      "Read current Kubernetes status across namespaces. Use nodes for capacity and usage for live CPU and memory.",
    parameters: {
      type: "object",
      properties: {
        resource: { type: "string", enum: Object.keys(api) },
        namespace: { type: "string" }
      },
      required: ["resource"],
      additionalProperties: false
    },
    async execute(_, { resource, namespace }, signal) {
      if (!Object.hasOwn(api, resource)) throw Error("Unknown resource")
      const dir = "/var/run/secrets/kubernetes.io/serviceaccount/"
      const result = await new Promise((resolve, reject) => {
        const req = get(
          {
            hostname: "kubernetes.default.svc",
            path: api[resource],
            ca: readFileSync(dir + "ca.crt"),
            headers: {
              Authorization:
                "Bearer " + readFileSync(dir + "token", "utf8").trim()
            },
            timeout: 12000,
            signal
          },
          (res) => {
            let data = ""
            res.setEncoding("utf8")
            res.on("data", (c) => (data += c))
            res.on("error", reject)
            res.on("end", () => {
              if (res.statusCode !== 200)
                return reject(Error("Cluster API returned " + res.statusCode))
              try {
                resolve(
                  JSON.parse(data)
                    .items.filter(
                      (v) => !namespace || v.metadata.namespace === namespace
                    )
                    .map(summary)
                )
              } catch {
                reject(Error("Invalid resource list"))
              }
            })
          }
        )
        req.on("timeout", () => req.destroy(Error("Cluster query timeout")))
        req.on("error", reject)
      })
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: {}
      }
    }
  })
}
