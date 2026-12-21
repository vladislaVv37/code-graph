import { expect, test, type Page } from "@playwright/test"
import type { Graph } from "../../src/core/model.js"
import { makeGraph } from "../core/helpers/graph.js"

async function pick(page: Page, name: string) {
  const input = page.getByTestId("search")
  await input.fill(name)
  await expect(page.getByTestId("search-hit").first()).toBeVisible()
  await input.press("Enter")
}

async function show(page: Page, graph: Graph) {
  await page.route("**/api/graph", route => route.fulfill({ json: graph }))
  await page.goto("/")
  await expect(page.getByTestId("node").first()).toBeVisible()
}

const nodeNumbers = (page: Page, which: "node" | "step") =>
  page.getByTestId("trail-" + which).locator(".trail-number").allTextContents()

test("a search for a route opens the numbered trail, expands both views and preserves the entry across switches", async ({ page }) => {
  await page.goto("/")
  await pick(page, "GET /items")
  const diagram = page.getByTestId("trail-diagram")
  await expect(page.getByTestId("trail-entry")).toContainText("GET /items")
  await expect(page.getByTestId("static-order")).toContainText("Conditions are not evaluated")
  await expect(page.getByTestId("trail-summary")).toContainText("5 steps · 1 on the way to results · 1 result")
  await expect(page.getByTestId("trail-node")).toHaveCount(1)
  await expect(page.getByTestId("trail-effect-node")).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("trail-effect-node")).toContainText("res.json")
  await expect(diagram.locator('.trail-row[data-lit="true"]')).toHaveCount(1)
  await page.getByTestId("trail-list").getByRole("button", { name: /4 calls without outside effects/ }).click()
  await expect(page.getByTestId("trail-node")).toHaveCount(5)
  expect(await nodeNumbers(page, "node")).toEqual(["1", "2", "3", "4", "5"])
  expect(await nodeNumbers(page, "step")).toEqual(await nodeNumbers(page, "node"))
  await expect(page.getByTestId("trail-step").nth(1)).toContainText("priceOf")
  await diagram.getByTestId("trail-fold").click()
  await expect(page.getByTestId("trail-step")).toHaveCount(1)
  await page.getByTestId("mode-beam").click()
  await expect(page.getByTestId("crumb-beam")).toContainText("GET /items")
  await expect(page.getByTestId("summary")).toContainText("listItems")
  await page.getByTestId("mode-trail").click()
  await expect(page.getByTestId("trail-node")).toHaveAttribute("data-id", "src/items.js#listItems")
  await expect(page.getByTestId("trail-entry")).toContainText("GET /items")
})

test("the function switch, path chooser, panel highlight and return all use the selected function", async ({ page }) => {
  await page.goto("/")
  await pick(page, "priceOf")
  await expect(page.getByTestId("mode-beam")).toHaveAttribute("aria-pressed", "true")
  await page.getByTestId("mode-trail").click()
  await expect(page.getByTestId("trail-node").first()).toHaveAttribute("data-id", "src/price.js#priceOf")
  await expect(page.getByTestId("trail-diagram")).toContainText("No outside effects found")
  await expect(page.getByTestId("trail-node")).toHaveCount(3)
  await page.getByTestId("mode-beam").click()
  await expect(page.getByTestId("crumb-beam")).toContainText("priceOf")
  await page.getByTestId("show-path").click()
  await expect(page.getByTestId("path-entry")).toHaveCount(3)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()
  await page.getByTestId("show-path").click()
  await page.getByTestId("path-entry").filter({ hasText: "GET /items" }).click()
  await expect(page.getByTestId("trail-summary")).toContainText("Path to priceOf · Path uses only sure links")
  await expect(page.getByTestId("static-order")).toBeVisible()
  await expect(page.getByTestId("trail-node")).toHaveCount(2)
  await expect(page.getByTestId("trail-node").last()).toHaveAttribute("data-id", "src/price.js#priceOf")
  await page.getByTestId("trail-step").first().click()
  await expect(page.getByTestId("code-panel")).toContainText("listItems")
  await expect(page.getByTestId("trail-line")).toHaveAttribute("data-line", "4")
  await expect(page.getByTestId("trail-line")).toBeInViewport()
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("code-panel")).toHaveCount(0)
  await page.getByTestId("back-to-beam").click()
  await expect(page.getByTestId("crumb-beam")).toContainText("priceOf")
  await page.getByTestId("crumb-overview").click()
  await page.locator('[data-id="file:src/items.js"][data-testid="node"]').click()
  await expect(page.getByTestId("mode-trail")).toBeDisabled()
  await expect(page.getByTestId("mode-trail")).toHaveAttribute("title", /one function/)
})

function branches() {
  const [start, db, save, log, send] = ["api.ts#run", "db.ts#connect", "db.ts#save", "debug.ts#log", "send.ts#send"]
  const graph = makeGraph({
    nodes: [start, db, save, log, send],
    edges: [[start, db, "ref"], [db, save, "import"], [start, log], [start, send, "call", "unsure"]],
    entryPoints: [{ id: "route:GET /app", kind: "route", nodes: [start] }],
    node: {
      [start]: { endLine: 7, doc: "Handles a request." },
      [save]: { externalCalls: [{ module: "pg", name: "db.query", lines: [12], count: 1 }] },
      [log]: { externalCalls: [{ module: "<global>", name: "console.log", lines: [15], count: 1 }] },
      [send]: { externalCalls: [{ module: "<global>", name: "fetch", lines: [8], count: 1 }] },
    },
  })
  graph.edges.forEach((edge, i) => { edge.lines = [i + 3] })
  return graph
}

test("a result lights exactly its parent chain, including a hidden secondary branch", async ({ page }) => {
  const graph = branches()
  await show(page, graph)
  await pick(page, "GET /app")
  const lit = page.locator('.trail-row[data-lit="true"] .trail-number')
  await expect(page.getByTestId("trail-step").first()).toContainText("Handles a request.")
  await expect(page.getByTestId("trail-diagram")).toContainText("passes on")
  await expect(page.getByTestId("trail-diagram")).toContainText("loads")
  await expect(page.locator('svg.trail-links path[data-unsure="true"]')).toHaveCSS("stroke-dasharray", "5px, 4px")
  expect(await nodeNumbers(page, "node")).toEqual(["1", "2", "3", "5"])
  await page.getByTestId("trail-effect-result").filter({ hasText: "db.query" }).click()
  await expect(lit).toHaveText(["1", "2", "3"])
  await page.getByTestId("trail-effect-node").filter({ hasText: "fetch" }).click()
  await expect(lit).toHaveText(["1", "5"])
  await page.getByTestId("trail-effect-result").filter({ hasText: "console.log" }).click()
  await expect(lit).toHaveText(["1", "4"])
  expect(await nodeNumbers(page, "step")).toEqual(["1", "2", "3", "4", "5"])
  await expect(page.locator('.trail-effect.effect-node[aria-pressed="true"]')).toContainText("console.log")
  await page.getByTestId("btn-sure-only").click()
  await expect(page.getByTestId("trail-effect-result").filter({ hasText: "fetch" })).toHaveCount(0)
  await expect(page.locator('svg.trail-links path[data-unsure="true"]')).toHaveCount(0)
})

test("selecting a result below the fold reveals that exact call and marks its line", async ({ page }) => {
  const id = "api.ts#run"
  const calls = Array.from({ length: 16 }, (_, i) => ({ module: "pg", name: `pool${i}.query`, count: 1, lines: [i + 2] }))
  const graph = makeGraph({
    nodes: [id], edges: [], entryPoints: [{ id: "route:GET /many", kind: "route", nodes: [id] }],
    node: { [id]: { externalCalls: calls, endLine: 18 } },
  })
  await page.route("**/api/source?*", route => route.fulfill({ json: {
    id, file: "api.ts", startLine: 1, endLine: 18, stale: false,
    code: ["function run() {", ...calls.map(c => `  ${c.name}()`), "}"].join("\n"),
  } }))
  await show(page, graph)
  for (const width of [1093, 390]) {
    await page.setViewportSize({ width, height: 615 })
    await pick(page, "GET /many")
    const card = page.getByTestId("trail-effect-node").last()
    await expect(card).not.toBeInViewport()
    if (width === 390) await page.getByRole("button", { name: "Steps", exact: true }).click()
    await page.getByTestId("trail-effect-result").last().press("Enter")
    await expect(card).toBeInViewport({ ratio: 0.98 })
    await expect(card).toHaveAttribute("aria-pressed", "true")
    if (width === 390) await expect(card).toBeFocused()
    await expect(page.locator('.trail-links path[data-effect][data-lit="true"]')).toHaveAttribute("data-effect", "15")
    await page.getByTestId("trail-node").click()
    await expect(page.getByTestId("trail-line")).toHaveAttribute("data-line", "17")
    await page.keyboard.press("Escape")
  }
})

test("each page draws at most forty functions, a repeated search resets both lists and scroll positions", async ({ page }) => {
  const nodes = Array.from({ length: 86 }, (_, i) => "app.js#step" + i)
  const graph = makeGraph({ nodes, edges: [], entryPoints: [{ id: "route:GET /wide", kind: "route", nodes }] })
  await show(page, graph)
  await pick(page, "GET /wide")
  const diagram = page.getByTestId("trail-diagram")
  await expect(page.getByTestId("mode-beam")).toBeDisabled()
  await expect(page.getByTestId("mode-beam")).toHaveAttribute("title", /40 nodes/)
  await expect(page.getByTestId("trail-node")).toHaveCount(40)
  await diagram.getByTestId("trail-more").click()
  await expect(page.getByTestId("trail-node")).toHaveCount(40)
  await expect(page.getByTestId("trail-node").first()).toHaveAttribute("data-anchor", "41")
  await page.getByTestId("trail-list").getByTestId("trail-more").click()
  await expect(page.getByTestId("trail-node")).toHaveCount(6)
  await expect(page.getByTestId("trail-node").last()).toHaveAttribute("data-anchor", "86")
  await diagram.getByTestId("trail-previous").click()
  await diagram.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(page.getByTestId("trail-node").first()).not.toBeInViewport()
  await pick(page, "GET /wide")
  await expect(page.getByTestId("trail-node").first()).toHaveAttribute("data-anchor", "1")
  await expect(page.getByTestId("trail-node").first()).toBeInViewport()
  await expect(page.getByTestId("trail-step").first()).toBeInViewport()
})

test("a refresh rereads effect rules, and a stale panel never marks an old call line", async ({ page }) => {
  const graph = branches()
  await page.route("**/api/reindex", route => route.fulfill({ json: {
    ...graph, generatedAt: "2026-01-01T00:00:02Z", settings: { effects: [], trailIgnore: ["send.ts"] },
  } }))
  await page.route("**/api/source?*", route => route.fulfill({ json: {
    id: "api.ts#run", file: "api.ts", startLine: 1, endLine: 7, code: "function run(){\n  // updated\n\n\n\n\n}", stale: true,
  } }))
  await show(page, graph)
  await pick(page, "GET /app")
  await expect(page.getByTestId("trail-effect-result")).toHaveCount(3)
  await page.getByTestId("trail-node").first().click()
  await expect(page.getByTestId("btn-refresh-panel")).toBeVisible()
  await expect(page.getByTestId("trail-line")).toHaveCount(0)
  await page.getByTestId("btn-refresh-panel").click()
  await expect(page.getByTestId("trail-entry")).toContainText("GET /app")
  await expect(page.getByTestId("trail-effect-result")).toHaveCount(2)
  await expect(page.getByTestId("trail-effect-result").filter({ hasText: "fetch" })).toHaveCount(0)
  await expect(page.getByTestId("code-panel")).toHaveCount(0)
})

test("paths obey the sure-only filter and an absent path still has the order note", async ({ page }) => {
  await show(page, branches())
  await pick(page, "send.ts#send")
  await page.getByTestId("show-path").click()
  await page.getByTestId("path-entry").click()
  await expect(page.getByTestId("trail-summary")).toContainText("Path includes unsure links")
  await expect(page.getByTestId("trail-diagram")).toContainText("name-match")
  await page.getByTestId("btn-sure-only").click()
  await expect(page.getByTestId("trail-summary")).toContainText("No path found")
  await expect(page.getByTestId("static-order")).toBeVisible()
  await expect(page.getByTestId("trail-node")).toHaveCount(0)
  await page.getByTestId("btn-sure-only").click()
  await expect(page.getByTestId("trail-node")).toHaveCount(2)
})

test("the diagram and list are accessible at narrow widths and the page never overflows", async ({ page }) => {
  await show(page, branches())
  await pick(page, "GET /app")
  for (const width of [1440, 1100, 1093, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 720 })
    await expect(page.getByTestId("trail-node").first()).toBeInViewport()
    await expect(page.getByTestId("static-order")).toBeInViewport()
    expect(await page.evaluate(() => {
      const diagram = document.querySelector(".trail-diagram")!
      return document.documentElement.scrollWidth > innerWidth || diagram.scrollWidth > diagram.clientWidth + 1
    }), String(width)).toBe(false)
  }
  await page.getByRole("button", { name: "Steps", exact: true }).click()
  await expect(page.getByTestId("trail-step").first()).toBeInViewport()
  await page.getByTestId("trail-effect-result").filter({ hasText: "db.query" }).click()
  await expect(page.getByTestId("trail-effect-node").filter({ hasText: "db.query" })).toBeInViewport()
})
