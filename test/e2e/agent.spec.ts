import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { expect, test } from "@playwright/test"

const env = { CODEGRAPH_HOME: resolve(".tmp/e2e-home") }
const cli = resolve("dist/cli/main.js")
const root = resolve(".tmp/e2e-shop")
const clear = () => execFileSync(process.execPath, [cli, "mcp", "--clear-activity", root],
  { env: { ...process.env, ...env }, windowsHide: true })

test("the live MCP log is opt-in, highlights only the delivered slice and follows the next tool call", async ({ page }) => {
  clear()
  const client = new Client({ name: "browser-test", version: "1" })
  const polls: string[] = []
  page.on("request", req => { if (req.url().includes("/api/activity")) polls.push(req.url()) })
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    expect(result.isError).toBeFalsy()
    return JSON.parse((result.content[0] as { text: string }).text)
  }
  try {
    await page.goto("/")
    await expect(page.getByTestId("node")).toHaveCount(10)
    expect(polls).toHaveLength(0)
    await page.getByTestId("btn-agent").click()
    await expect(page.getByTestId("agent-setup")).toContainText("codegraph mcp --activity")
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", root, "--activity"], env }))
    const radius = await call("blast_radius", { target: "priceOf" })
    const rows = page.getByTestId("agent-call")
    await expect(rows).toHaveCount(1, { timeout: 8_000 })
    await expect(page.locator(".agent-dot")).toBeVisible()
    await expect(rows.first()).toContainText("blast_radius")
    await rows.first().click()
    await expect(page.locator(".agent-dot")).toBeHidden()
    const nodes = page.locator(".node.function")
    await expect(nodes).toHaveCount(radius.callers.length + radius.tests.length + 1)
    await expect(page.locator(".node.function.target")).toHaveAttribute("data-id", "src/price.js#priceOf")
    await expect(page.locator(".react-flow__edge").first()).toBeVisible()
    const summary = page.getByTestId("agent-summary")
    await expect(summary).toContainText("of source in those files")
    await expect(summary).not.toContainText("another version")
    await page.getByTestId("agent-follow").click()
    await page.getByTestId("btn-agent").click()
    await call("find", { query: "total" })
    await expect(page.getByTestId("crumb-agent")).toContainText("find total", { timeout: 8_000 })
    await expect(summary).not.toContainText("of source")
    await expect(nodes).toHaveCount(2)
    expect(polls.some(url => url.includes("after="))).toBe(true)
    await page.getByTestId("btn-agent").click()
    await page.getByTestId("agent-follow").click()
    await expect(rows.first()).toContainText("find")
    await page.getByTestId("btn-agent").click()
    await expect(page.getByTestId("agent-feed")).toBeHidden()
    const count = polls.length
    await page.waitForTimeout(2200)
    expect(polls).toHaveLength(count)
  } finally {
    await client.close()
    clear()
  }
})

test("an older version warns about missing and omitted ids, even on a phone", async ({ page }) => {
  const entry = { id: "1", tool: "function", args: { id: "a.ts#was" }, ids: ["a.ts#was"], idsTotal: 302, targets: [],
    ms: 4, v: "old", at: new Date().toISOString(), files: 1, bytes: 222, sourceBytes: 400 }
  await page.route("**/api/activity*", route => route.fulfill({ json: {
    entries: [entry], reset: true, generatedAt: "other", v: "different",
  } }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  await page.getByTestId("btn-agent").click()
  await expect(page.getByTestId("agent-call")).toContainText("Different version")
  await page.getByTestId("agent-call").click()
  const summary = page.getByTestId("agent-summary")
  await expect(summary).toContainText("This call was answered from another version of the project.")
  await expect(summary).toContainText("1 node is missing")
  await expect(summary).toContainText("Try Refresh")
  await expect(summary).toContainText("301 more IDs")
  await expect(page.locator(".node.function")).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
