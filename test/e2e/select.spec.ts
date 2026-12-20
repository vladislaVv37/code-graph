import { expect, test, type Page } from "@playwright/test"

const node = (page: Page, id: string) => page.locator(`[data-testid="node"][data-id="${id}"]`)

test("click dims the rest and shows the summary without moving nodes", async ({ page }) => {
  await page.goto("/")
  await node(page, "file:src/price.js").dblclick()
  await expect(node(page, "src/price.js#priceOf")).toBeVisible()
  const before = await node(page, "file:src/items.js").boundingBox()
  await node(page, "src/price.js#priceOf").click()
  await expect(page.getByTestId("summary")).toContainText("Affected: 3 entry points and 4 functions")
  await expect(page.getByTestId("summary")).toContainText("Uses: 2 functions")
  await expect(page.getByTestId("summary")).toContainText("In test files: 1")
  await expect(node(page, "file:src/store.js")).toHaveAttribute("data-dim", "true")
  await expect(node(page, "file:src/store.js")).toHaveCSS("opacity", "0.15")
  await expect(node(page, "file:src/items.js")).toHaveAttribute("data-dim", "false")
  expect(await node(page, "file:src/items.js").boundingBox()).toEqual(before)
  await page.keyboard.press("Escape")
  await expect(page.locator('[data-testid="node"][data-dim="true"]')).toHaveCount(0)
  await expect(page.getByTestId("summary")).toBeHidden()
})

test("click on a file selects all its functions; sure-only recomputes", async ({ page }) => {
  await page.goto("/")
  await node(page, "file:src/hub.js").click()
  await expect(page.getByTestId("summary")).toContainText("Affected: 0 entry points and 1 function (1 via unsure links)")
  await expect(page.getByTestId("summary")).toContainText("Not counted: 1 name-only call on untyped values")
  await page.getByTestId("btn-sure-only").click()
  await expect(page.getByTestId("summary")).toContainText("Affected: 0 entry points and 0 functions")
})

test("sure links only is a toggle and stays on when the selection changes", async ({ page }) => {
  await page.goto("/")
  await node(page, "file:src/price.js").click()
  const sure = page.getByTestId("btn-sure-only")
  await expect(sure).toHaveAttribute("aria-pressed", "false")
  await sure.click()
  await expect(sure).toHaveAttribute("aria-pressed", "true")
  await node(page, "file:src/hub.js").click()
  await expect(sure).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("summary")).toContainText("Affected: 0 entry points and 0 functions")
  await sure.click()
  await expect(sure).toHaveAttribute("aria-pressed", "false")
  await expect(page.getByTestId("summary")).toContainText("Affected: 0 entry points and 1 function (1 via unsure links)")
})

test("a file expands in place and the first click moves nothing", async ({ page }) => {
  await page.goto("/")
  const file = node(page, "file:src/price.js")
  await file.hover()                                             // waits until the node has stopped moving
  const start = (await file.boundingBox())!
  await file.click()
  await expect(page.getByTestId("summary")).toBeVisible()
  expect(await file.boundingBox()).toEqual(start)                // the summary appeared, the canvas did not move
  await file.dblclick()
  await node(page, "src/price.js#priceOf").hover()
  const open = (await file.boundingBox())!
  expect(Math.abs(open.x - start.x)).toBeLessThan(2)
  expect(Math.abs(open.y - start.y)).toBeLessThan(2)
})

test("a click on the empty canvas clears the selection and the summary strip keeps its height", async ({ page }) => {
  await page.goto("/")
  const strip = page.getByTestId("strip")
  const hint = (await strip.boundingBox())!
  await node(page, "file:src/price.js").click()
  await expect(page.getByTestId("summary")).toBeVisible()
  expect(await strip.boundingBox()).toEqual(hint)
  await page.locator(".react-flow__pane").click({ position: { x: 8, y: 8 } })
  await expect(page.getByTestId("summary")).toBeHidden()
  await expect(page.locator('[data-testid="node"][data-dim="true"]')).toHaveCount(0)
  await expect(strip).toContainText("Click a file or a function")
})

test("the node that was opened keeps its place on the screen in every frame", async ({ page }) => {
  await page.goto("/")
  const file = node(page, "file:src/price.js")
  await file.hover()
  const start = (await file.boundingBox())!
  await page.evaluate(() => {
    const corners: { x: number; y: number }[] = []
    Object.assign(window, { corners })
    const watch = () => {
      const element = document.querySelector('[data-testid="node"][data-id="file:src/price.js"]')
      if (element) corners.push({ x: element.getBoundingClientRect().x, y: element.getBoundingClientRect().y })
      requestAnimationFrame(watch)
    }
    watch()
  })
  await file.dblclick()
  await expect(node(page, "src/price.js#priceOf")).toBeVisible()
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))   // two more frames
  const corners: { x: number; y: number }[] = await page.evaluate(() => (window as unknown as { corners: { x: number; y: number }[] }).corners)
  expect(corners.length).toBeGreaterThan(3)
  for (const corner of corners) {
    expect(Math.abs(corner.x - start.x)).toBeLessThan(1)
    expect(Math.abs(corner.y - start.y)).toBeLessThan(1)
  }
})

test.describe("a window the opened file no longer fits", () => {
  test.use({ viewport: { width: 1100, height: 470 } })     // the canvas is 366 px high: the shop (360 px) fits at zoom 0.88

  test("the map appears when an opened file pushes the graph out of the window", async ({ page }) => {
    await page.goto("/")
    await expect(page.locator('[data-testid="node"]')).toHaveCount(10)
    await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
    await node(page, "file:src/price.js").dblclick()
    await expect(node(page, "src/price.js#priceOf")).toBeVisible()
    await expect(page.locator(".react-flow__minimap")).toBeVisible()
    await expect(page.locator(".react-flow__node[tabindex]")).toHaveCount(0)     // nodes are not keyboard stops
  })

  test("the map goes away again when the file is closed and the graph is in sight", async ({ page }) => {
    await page.goto("/")
    const file = node(page, "file:src/price.js")
    await file.dblclick()
    await expect(page.locator(".react-flow__minimap")).toBeVisible()
    await file.dblclick({ position: { x: 12, y: 10 } })                          // the title row of the frame
    await expect(node(page, "src/price.js#priceOf")).toBeHidden()
    await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
  })

  test("a view moved by hand changes nothing about the map until the next layout", async ({ page }) => {
    await page.goto("/")
    const file = node(page, "file:src/price.js")
    await file.hover()                                                           // waits until the node has stopped moving
    const start = (await file.boundingBox())!
    const pane = (await page.locator(".react-flow__pane").boundingBox())!
    await page.mouse.move(pane.x + 60, pane.y + 200)                             // empty canvas, left of the graph
    await page.mouse.down()
    await page.mouse.move(pane.x + 560, pane.y + 200, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await file.boundingBox())!.x).toBeGreaterThan(start.x + 400)
    await expect(page.locator(".react-flow__minimap")).toHaveCount(0)            // half of the graph is out of the window now
  })
})
