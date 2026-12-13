import { defineConfig } from "vitest/config"

const exclude = ["**/node_modules/**", "**/dist/**"]

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["web/**/*.test.ts", "apps/**/*.test.ts", "packages/**/*.test.ts"],
          exclude,
          sequence: { groupOrder: 0 }
        }
      },
      {
        test: {
          name: "e2e",
          include: ["e2e/**/*.test.ts"],
          exclude,
          fileParallelism: false,
          isolate: false,
          sequence: { groupOrder: 1 }
        }
      }
    ]
  }
})
