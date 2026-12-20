import { parseArgs } from "node:util"

export function parse(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      run: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      headed: { type: "boolean" },
      mode: { type: "string" },
      fixture: { type: "string" },
      purge: { type: "boolean" },
      role: { type: "string" },
      name: { type: "string" },
      title: { type: "string" },
      placeholder: { type: "string" },
      text: { type: "string" },
      exact: { type: "boolean" },
      value: { type: "string" },
      key: { type: "string" },
      timeout: { type: "string" },
      hidden: { type: "boolean" },
      expect: { type: "string" },
      path: { type: "string" },
      "full-page": { type: "boolean" },
      data: { type: "string" },
      root: { type: "string" },
      region: { type: "string" },
      post: { type: "string" },
      thread: { type: "boolean" }
    }
  })
  return {
    ...values,
    command: positionals[0],
    action: positionals[1],
    rest: positionals.slice(2)
  }
}
export type Args = ReturnType<typeof parse>
export function required(value: string | undefined, flag: string) {
  if (value === undefined) throw Error("Missing " + flag)
  return value
}
