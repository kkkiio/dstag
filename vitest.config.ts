import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["web/**/*.test.ts", "apps/**/*.test.ts", "packages/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"]
  }
})
