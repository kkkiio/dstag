const support = { import: ["support/**/*.ts", "steps/**/*.steps.ts"] }
export default support
export const live = {
  ...support,
  paths: ["live/*.feature"],
  worldParameters: { live: true },
  format: ["progress"]
}
