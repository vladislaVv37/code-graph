import { defineConfig, devices } from "@playwright/test"

export default defineConfig({
  testDir: "test/e2e",
  workers: 1,
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  use: { baseURL: "http://127.0.0.1:4599" },
  webServer: [
    {
      command: "node dist/cli/main.js serve .tmp/e2e-shop --no-open --port 4599",
      url: "http://127.0.0.1:4599/api/graph",
      reuseExistingServer: false,
    },
    // the generated project over the canvas budget (test/e2e/big-project.mjs), for big.spec.ts
    { command: "node dist/cli/main.js serve .tmp/e2e-big --no-open --port 4598", url: "http://127.0.0.1:4598/api/graph", reuseExistingServer: false },
  ],
})
