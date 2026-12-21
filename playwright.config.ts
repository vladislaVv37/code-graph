import { defineConfig, devices } from "@playwright/test"
import { resolve } from "node:path"

const env = { CODEGRAPH_HOME: resolve(".tmp/e2e-home") }

export default defineConfig({
  testDir: "test/e2e",
  workers: 1,
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  use: { baseURL: "http://127.0.0.1:4599" },
  webServer: [
    {
      command: "node dist/cli/main.js serve .tmp/e2e-shop --no-open --no-changes --port 4599",
      env,
      url: "http://127.0.0.1:4599/api/graph",
      reuseExistingServer: false,
    },
    // the generated project over the canvas budget (test/e2e/big-project.mjs), for big.spec.ts
    {
      command: "node dist/cli/main.js serve .tmp/e2e-big --no-open --no-changes --port 4598",
      env, url: "http://127.0.0.1:4598/api/graph", reuseExistingServer: false,
    },
    {
      command: "node dist/cli/main.js serve .tmp/e2e-changes --no-open --port 4597",
      env, url: "http://127.0.0.1:4597/api/graph", reuseExistingServer: false,
    },
    {
      command: "node dist/cli/main.js serve .tmp/e2e-nogit --no-open --port 4596",
      env, url: "http://127.0.0.1:4596/api/graph", reuseExistingServer: false,
    },
  ],
})
