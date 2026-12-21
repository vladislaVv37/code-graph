import { readFileSync, writeFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"
import { MAP_HEIGHT, MAP_MARGIN, MAP_WIDTH } from "../../web/src/viewport.js"

const node = (page: Page, id: string) => page.locator(`[data-testid="node"][data-id="${id}"]`)
const PRICE_FILE = ".tmp/e2e-shop/src/price.js"

test("double click on a function opens its code", async ({ page }) => {
  await page.goto("/")
  await node(page, "file:src/price.js").dblclick()
  await node(page, "src/price.js#priceOf").dblclick()
  const panel = page.getByTestId("code-panel")
  await expect(panel).toContainText("src/price.js:3-5")
  await expect(panel).toContainText("priceOf(item)")
  await expect(panel).toContainText("Цена товара с наценкой.")
  await expect(panel).toContainText("return round(base(item) * 1.2)")
  await expect(panel).toContainText("Callers (4)")
  await expect(panel).toContainText("Calls (2)")
  await expect(panel.getByRole("link", { name: "Open in VS Code" })).toHaveAttribute("href", /^vscode:\/\/file\/.+src\/price\.js:3$/)
  await panel.getByText("listItems").click()
  await expect(page.getByTestId("summary")).toContainText("listItems")
})

test("health badge, node count, collapse all, hide tests", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByTestId("health")).toBeVisible()
  await node(page, "file:src/price.js").dblclick()
  await expect(page.getByTestId("node-count")).toContainText("12")
  await page.getByTestId("btn-collapse-all").click()
  await expect(page.getByTestId("node-count")).toContainText("10")
  await page.getByTestId("toggle-tests").click()
  await expect(node(page, "file:test/price.test.js")).toHaveCount(0)
})

test("a file changed after indexing is flagged until refresh", async ({ page }) => {
  const original = readFileSync(PRICE_FILE, "utf8")
  try {
    await page.goto("/")
    await node(page, "file:src/price.js").dblclick()
    writeFileSync(PRICE_FILE, "// правка\n" + original)
    await node(page, "src/price.js#priceOf").dblclick()
    await expect(page.getByTestId("code-panel")).toContainText("File changed after indexing")
    await page.getByTestId("btn-refresh").click()
    await expect(page.getByTestId("code-panel")).toContainText("src/price.js:4-6")
    await expect(page.getByTestId("code-panel")).not.toContainText("File changed after indexing")
  } finally {
    writeFileSync(PRICE_FILE, original)
    await page.getByTestId("btn-refresh").click()          // the server's graph matches the files again
    await expect(page.getByTestId("code-panel")).toContainText("src/price.js:3-5")
  }
})

test("the panel does not cover the function it was opened for", async ({ page }) => {
  await page.goto("/")                                             // the default window of the browser tests is 1280 px wide
  await node(page, "file:src/store.js").dblclick()
  const fn = node(page, "src/store.js#add")
  await fn.hover()                                                 // waits until the node has stopped moving
  expect((await fn.boundingBox())!.x).toBeGreaterThan(1280 - 440)  // it stands where the panel will be
  await fn.dblclick()
  const panel = page.getByTestId("code-panel")
  await expect(panel).toContainText("add")
  const edge = (await panel.boundingBox())!.x
  await expect.poll(async () => { const b = (await fn.boundingBox())!; return b.x + b.width }).toBeLessThanOrEqual(edge - 23)
  expect((await fn.boundingBox())!.x).toBeGreaterThanOrEqual(0)
})

test.describe("a window too small for the graph", () => {
  test.use({ viewport: { width: 1100, height: 300 } })             // the canvas is 196 px high: the last row of the shop is below it

  test("a file picked in the search comes into sight", async ({ page }) => {
    await page.goto("/")
    const file = node(page, "file:src/util.js")
    const bottom = async () => { const b = (await file.boundingBox())!; return b.y + b.height }
    await expect(page.locator('[data-testid="node"]')).toHaveCount(10)
    expect(await bottom()).toBeGreaterThan(300)                    // below the window at first
    await page.getByTestId("search").fill("util")
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("summary")).toContainText("src/util.js")
    await expect.poll(bottom).toBeLessThanOrEqual(300 - 23)
  })
})

test("with the tests hidden the search leaves their files out", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("price")
  await expect(page.getByTestId("search-hit")).toHaveCount(3)      // priceOf, src/price.js, test/price.test.js
  await page.keyboard.press("Escape")
  await page.getByTestId("toggle-tests").click()
  await expect(page.getByTestId("toggle-tests")).toHaveAttribute("aria-pressed", "true")
  await page.getByTestId("search").fill("pric")                   // another text than the one left in the field, so that the field changes
  await expect(page.getByTestId("search-hit")).toHaveCount(2)
  await expect(page.getByTestId("search-hit").filter({ hasText: "price.test" })).toHaveCount(0)
})

test("Esc closes the panel first, then clears the selection", async ({ page }) => {
  await page.goto("/")
  await node(page, "file:src/price.js").dblclick()
  await node(page, "src/price.js#priceOf").dblclick()
  await expect(page.getByTestId("code-panel")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("code-panel")).toBeHidden()
  await expect(page.getByTestId("summary")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("summary")).toBeHidden()
})

test("the panel opens from the full beam too, and its close button closes it", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("total")
  await page.getByTestId("search-hit").filter({ hasText: "src/cart.js" }).click()
  await node(page, "src/cart.js#total").dblclick()
  const panel = page.getByTestId("code-panel")
  await expect(panel).toContainText("src/cart.js:2-4")
  await expect(panel).toContainText("Callers (1)")
  await page.getByRole("button", { name: "Close the code panel" }).click()
  await expect(panel).toBeHidden()
  await expect(page.getByTestId("crumb-beam")).toContainText("beam of total")
})

test("the health list opens and closes with a click on the badge", async ({ page }) => {
  await page.goto("/")
  const badge = page.getByTestId("health")
  await expect(badge).toHaveText("✓")                                // the shop has no unresolved import, link or skipped file
  await expect(badge).toHaveAccessibleName("Index health: no warnings")
  await badge.click()
  await expect(badge).toHaveAttribute("aria-expanded", "true")
  await expect(page.getByTestId("health-list")).toContainText("Unresolved method calls6")
  await expect(page.getByTestId("health-list")).not.toContainText("src/items.js:4")
  await expect(page.getByTestId("health-list")).not.toContainText("src/items.js:8")
  await expect(page.getByTestId("health-list")).toContainText("src/legacy.js:9")
  await badge.click()
  await expect(page.getByTestId("health-list")).toHaveCount(0)
})

test("a refresh that fails keeps the graph on the screen and says what happened", async ({ page }) => {
  let answer: () => void = () => {}
  const held = new Promise<void>((done) => { answer = done })
  await page.route("**/api/reindex", async (route) => {
    await held
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "The disk is not readable" }) })
  })
  await page.goto("/")
  await node(page, "file:src/price.js").dblclick()
  await expect(node(page, "src/price.js#priceOf")).toBeVisible()
  await page.getByTestId("btn-refresh").click()
  await expect(page.getByTestId("btn-refresh")).toBeDisabled()          // while the request runs
  answer()
  await expect(page.getByRole("alert")).toHaveText(
    "Could not index the project again: The disk is not readable. The graph on the screen is the one from before.")
  await expect(page.getByTestId("btn-refresh")).toBeEnabled()
  await expect(page.getByTestId("node-count")).toContainText("12")
  await expect(node(page, "src/price.js#priceOf")).toBeVisible()
})

test("after a refresh the panel of a function that is gone closes; what is left stays", async ({ page }) => {
  const STORE_FILE = ".tmp/e2e-shop/src/store.js"
  const original = readFileSync(STORE_FILE, "utf8")
  try {
    await page.goto("/")
    await node(page, "file:src/store.js").dblclick()
    await node(page, "src/store.js#add").dblclick()
    await expect(page.getByTestId("code-panel")).toContainText("src/store.js:4-4")
    writeFileSync(STORE_FILE, original.replace("  add(item) { items.push(item) },\n", ""))
    await page.getByTestId("btn-refresh").click()
    await expect(page.getByTestId("code-panel")).toBeHidden()
    await expect(node(page, "src/store.js#add")).toHaveCount(0)
    await expect(node(page, "src/store.js#all")).toBeVisible()          // the file stays expanded
    await expect(page.getByTestId("summary")).toBeHidden()              // the selection was the function that is gone
  } finally {
    writeFileSync(STORE_FILE, original)
    await page.getByTestId("btn-refresh").click()
    await expect(node(page, "src/store.js#add")).toBeVisible()
  }
})

test("when the panel opens and the graph fits next to it, the whole graph stays in sight and no map comes on", async ({ page }) => {
  await page.goto("/")                                             // 1280 px: the canvas keeps 840, the shop is about 650 px wide
  await node(page, "file:src/price.js").dblclick()
  const fn = node(page, "src/price.js#priceOf")
  await fn.hover()
  const zoom = () => page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector(".react-flow__viewport")!).transform).a)
  const before = await zoom()
  await fn.dblclick()
  const panel = page.getByTestId("code-panel")
  await expect(panel).toContainText("priceOf")
  const edge = (await panel.boundingBox())!.x
  const rightmost = () => page.locator('[data-testid="node"]').evaluateAll((all) => Math.max(...all.map((e) => e.getBoundingClientRect().right)))
  await expect.poll(rightmost).toBeLessThanOrEqual(edge - 23)
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
  expect(await zoom()).toBe(before)
})

test.describe("a window where the graph does not fit next to the panel", () => {
  test.use({ viewport: { width: 1100, height: 700 } })             // the canvas keeps 660 px: the shop needs about 700

  test("the function the panel was opened for ends clear of the map", async ({ page }) => {
    await page.goto("/")
    await node(page, "file:src/util.js").dblclick()
    const fn = node(page, "src/util.js#round")
    await fn.hover()
    await fn.dblclick()
    const panel = page.getByTestId("code-panel")
    await expect(panel).toContainText("round")
    const map = page.locator(".react-flow__minimap")
    await expect(map).toBeVisible()
    const clear = async () => {
      const [b, m] = [(await fn.boundingBox())!, (await map.boundingBox())!]
      return b.x + b.width <= m.x - 23 || b.y + b.height <= m.y - 23         // to the left of the map, or above it
    }
    await expect.poll(clear).toBe(true)
    const box = (await fn.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual((await panel.boundingBox())!.x - 23)     // and not under the panel
    expect(box.x).toBeGreaterThanOrEqual(23)
    expect(box.y).toBeGreaterThanOrEqual(104 + 23)                 // below the header and the summary strip
  })

  test("the map comes on when the panel narrows the canvas, and goes when the graph is back in sight", async ({ page }) => {
    await page.goto("/")
    await node(page, "file:src/util.js").dblclick()                // opened, the shop is 653 px wide (price.js would push it out)
    const fn = node(page, "src/util.js#round")
    await fn.hover()
    const map = page.locator(".react-flow__minimap")
    await expect(map).toHaveCount(0)                               // 1100 px: the shop fits the whole canvas
    await fn.dblclick()
    await expect(page.getByTestId("code-panel")).toBeVisible()
    await expect(map).toBeVisible()                                // 660 px: it does not fit next to the panel
    // the map is drawn by the numbers the rule uses: MAP_WIDTH x MAP_HEIGHT, MAP_MARGIN from the right and the bottom
    const [m, canvas] = [(await map.boundingBox())!, (await page.locator(".canvas").boundingBox())!]
    expect([m.width, m.height]).toEqual([MAP_WIDTH, MAP_HEIGHT])
    expect(canvas.x + canvas.width - (m.x + m.width)).toBeCloseTo(MAP_MARGIN, 0)
    expect(canvas.y + canvas.height - (m.y + m.height)).toBeCloseTo(MAP_MARGIN, 0)
    await page.keyboard.press("Escape")
    await expect(page.getByTestId("code-panel")).toBeHidden()
    await expect(map).toHaveCount(0)                               // the wider canvas holds the whole graph again
    const sides = () => page.locator('[data-testid="node"]').evaluateAll((all) =>
      [Math.min(...all.map((e) => e.getBoundingClientRect().left)), Math.max(...all.map((e) => e.getBoundingClientRect().right))])
    await expect.poll(async () => { const [left, right] = await sides(); return left >= 23 && right <= 1100 - 23 }).toBe(true)
  })
})

test.describe("a window the overview does not fit", () => {
  test.use({ viewport: { width: 1100, height: 340 } })             // the canvas is 236 px high: the last row of the shop is below it

  test("a wide typeface and a comparison picker leave the Overview button clickable", async ({ page }) => {
    await page.route("**/api/bases", route => route.fulfill({ json: {
      auto: false, default: "session", options: [{ id: "session", info: { kind: "session", startedAt: new Date().toISOString() } }],
    } }))
    await page.goto("/")
    await page.addStyleTag({ content: ".header, .header button { font-family: Verdana, sans-serif; letter-spacing: 1px }" })
    await expect(page.getByTestId("base-picker")).toBeVisible()
    await page.getByTestId("search").fill("base")
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("crumb-beam")).toBeVisible()
    const overview = page.getByTestId("crumb-overview")
    const modes = page.getByTestId("mode-beam")
    for (const width of [1600, 1520, 1400, 1300, 1100]) {
      await page.setViewportSize({ width, height: 340 })
      const box = (await overview.boundingBox())!
      expect(box.width, String(width)).toBeGreaterThanOrEqual(24)
      expect(box.x + box.width, String(width)).toBeLessThanOrEqual((await modes.boundingBox())!.x)
      await expect(page.getByTestId("btn-agent")).toBeInViewport({ ratio: 1 })
    }
    await overview.click()
    await expect(page.getByTestId("crumb-beam")).toBeHidden()
  })

  test("a reveal the canvas cannot show is dropped for good, not made after a later layout", async ({ page }) => {
    await page.goto("/")
    await expect(page.locator('[data-testid="node"]')).toHaveCount(10)
    const transform = () => page.locator(".react-flow__viewport").evaluate((e) => getComputedStyle(e).transform)
    const start = await transform()
    await page.getByTestId("search").fill("base")
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("crumb-beam")).toContainText("beam of base")
    await node(page, "src/price.js#priceOf").dblclick()
    const panel = page.getByTestId("code-panel")
    await expect(panel).toContainText("Calls (2)")
    await panel.getByRole("button", { name: "round" }).click()     // the beam of base shows neither round nor src/util.js
    await expect(page.getByTestId("summary")).toContainText("round")
    await expect(node(page, "src/util.js#round")).toHaveCount(0)
    await expect(node(page, "file:src/util.js")).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await page.getByTestId("crumb-overview").click()
    await expect(page.locator('[data-testid="node"][data-type="file"]')).toHaveCount(10)
    // the overview is fitted as at the start: the request for round, which nothing on the beam stood for, is gone
    await expect.poll(transform).toBe(start)
    await page.waitForTimeout(500)
    expect(await transform()).toBe(start)
  })
})
