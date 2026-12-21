import { expect, test, type Page } from "@playwright/test"
import type { Graph } from "../../src/core/model.js"
import { makeGraph, type GraphSpec } from "../core/helpers/graph.js"

async function show(page: Page, graph: Graph) {
  await page.route("**/api/graph", route => route.fulfill({ json: graph }))
  await page.goto("/")
  await expect(page.getByTestId("node").first()).toBeVisible()
}

test("the search can reach the last of many equal labels with the mouse and keyboard", async ({ page }) => {
  const nodes = Array.from({ length: 53 }, (_, i) => "app.js#handler" + i)
  const graph = makeGraph({ nodes, edges: [], entryPoints: nodes.map((id, i) => ({
    id: "route:GET /" + (i + 1).toString().padStart(2, "0"), kind: "route", nodes: [id],
  })) })
  for (const entry of graph.entryPoints) entry.label = "GET /"
  await show(page, graph)
  const input = page.getByTestId("search")
  await input.fill("GET /")
  const hits = page.getByTestId("search-hit")
  await expect(page.getByTestId("search-count")).toContainText("53")
  await expect(hits.first()).toHaveAttribute("aria-setsize", "53")
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229 })
  await expect(input).toHaveValue("GET /")
  for (let i = 0; i < 20; i++) await input.press("ArrowDown")
  await expect(hits.nth(20)).toHaveAttribute("aria-selected", "true")
  await expect(hits.nth(20)).toBeInViewport()
  await input.press("Enter")
  await expect(page.getByTestId("trail-node")).toHaveAttribute("data-id", nodes[20])
  await input.fill("GET /")
  const list = page.getByRole("listbox")
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(hits.last()).toHaveAttribute("aria-posinset", "53")
  await hits.last().click()
  await expect(page.getByTestId("trail-node")).toHaveAttribute("data-id", nodes[52])
  await input.fill("route:GET /21")
  await expect(hits).toHaveCount(1)
  await expect(hits.first()).toContainText("app.js:21")
  await input.press("Enter")
  await expect(page.getByTestId("trail-node")).toHaveAttribute("data-id", nodes[20])
})

test("the warning badge shows syntax and scan errors and the lists lead to source lines", async ({ page }) => {
  const graph = makeGraph({ nodes: ["shop.js#price"], edges: [] })
  graph.skipped = [{ path: "views/product.astro", reason: "unsupported" }]
  Object.assign(graph.stats, {
    skippedFiles: 1, dynamicCalls: 1, unlinkedReferences: 1, unresolvedMemberCalls: 1,
    unresolvedImports: [{ file: "shop.js", specifier: "./missing", line: 2 }],
    syntaxErrors: [{ file: "shop.js", line: 3, column: 4, code: 1109, message: "Expression expected." }],
    unmatchedIgnore: ["missing/**"], profileFolders: ["Edge/User Data"],
    callSites: [{ file: "shop.js", dynamic: [6], unlinked: [8], unresolved: [17] }],
  })
  await show(page, graph)
  const badge = page.getByTestId("health")
  await expect(badge).toContainText("⚠ 6")
  await expect(page.getByRole("alert")).toContainText("Graph may be incomplete. Syntax errors · shop.js:3:4")
  await badge.click()
  const list = page.getByTestId("health-list")
  for (const item of ["shop.js:3:4", "TS1109", "missing/**", "Edge/User Data", "views/product.astro", "unsupported",
    "shop.js:6", "shop.js:8", "shop.js:17"]) await expect(list).toContainText(item)
  await expect(list.getByText(/shop\.js:3:4/)).toBeVisible()
  for (const line of [2, 3, 6, 8, 17]) {
    await expect(list.locator(`a[href="vscode://file/test/shop.js:${line}"]`)).toBeVisible()
  }
  await expect(list.getByRole("link", { name: /views\/product\.astro/ })).toHaveAttribute("href", "vscode://file/test/views/product.astro:1")
  await list.getByRole("link").first().focus()
  await page.keyboard.press("Escape")
  await expect(list).toBeHidden()
  await expect(badge).toBeFocused()
})

test("a dense beam can be expanded without changing the blast summary or clipping file names", async ({ page }) => {
  const targets = ["lib.js#send", "lib.js#also"]
  const path = "packages/tool/src/node/__tests__/options/reading.spec.ts"
  const callers = Array.from({ length: 30 }, (_, i) => path + "#caller" + i)
  const edges: GraphSpec["edges"] = [["lib.js#send", "lib.js#also"]]
  for (const caller of callers) for (const to of targets) edges.push([caller, to, "call", "unsure"])
  await show(page, makeGraph({ nodes: [...targets, ...callers], edges }))
  await page.getByTestId("search").fill("send")
  await page.keyboard.press("Enter")
  const compact = page.getByTestId("compact-beam")
  await expect(compact).toHaveAttribute("aria-pressed", "true")
  const heading = page.locator(".frame-title").filter({ hasText: "reading.spec.ts" })
  await expect(heading).toBeVisible()
  expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(heading).toHaveAttribute("title", path)
  const summary = await page.getByTestId("summary").innerText()
  const links = page.locator(".react-flow__edge.unsure")
  expect(await links.count()).toBeLessThan(30)
  await compact.click()
  await expect(links).toHaveCount(60)
  expect(await page.getByTestId("summary").innerText()).toBe(summary)
  await compact.click()
  await expect.poll(() => links.count()).toBeLessThan(30)
  for (const width of [390, 320, 1093, 1366]) {
    await page.setViewportSize({ width, height: 768 })
    const controls = page.getByRole("group", { name: "Hidden nodes of the beam" })
    await expect(controls).toBeInViewport({ ratio: 1 })
    expect((await controls.boundingBox())!.y + (await controls.boundingBox())!.height)
      .toBeLessThanOrEqual((await page.locator(".canvas").boundingBox())!.y + 1)
  }
})

test("header controls stay in reach and the beam button follows its current target", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("priceOf")
  await page.keyboard.press("Enter")
  await expect(page).toHaveTitle(/e2e-shop.*Code Graph/)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("e2e-shop")
  await expect(page.getByTestId("btn-beam")).toBeDisabled()
  for (const width of [1366, 1100, 1093, 1024, 960, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 768 })
    expect(await page.evaluate(() => {
      return Array.from(document.querySelectorAll(".header :is(input, button, select), .strip button")).flatMap(el => {
        const box = el.getBoundingClientRect()
        return box.left < 0 || box.right > innerWidth + 0.5 || box.width < 24 ? [el.getAttribute("data-testid")] : []
      })
    }), String(width)).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await expect(page.locator(".node.function.target")).toBeInViewport({ ratio: 0.99 })
  }
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.locator('[data-testid="node"][data-id="src/cart.js#total"]').click()
  await expect(page.getByTestId("btn-beam")).toBeEnabled()
})
