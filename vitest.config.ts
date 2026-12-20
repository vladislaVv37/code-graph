import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/e2e/**", "test/fixtures/**"],
    // Many tests build a real TypeScript program, some of them several. Alone such a test takes a second or two; with
    // every test file running at once on a busy machine or a small CI runner it has taken more than the default 5 s.
    testTimeout: 30_000,
  },
})
