import { expect, test } from "@playwright/test"

test.describe("a window too small for the graph", () => {
  test.use({ viewport: { width: 1100, height: 300 } })     // too low: the canvas is 196 px high, the shop needs 360

  test("the graph opens at a readable zoom, with a map of the whole", async ({ page }) => {
    await page.goto("/")
    const file = page.locator('[data-testid="node"][data-id="file:src/price.js"]')
    await expect(file).toBeVisible()
    expect((await file.boundingBox())!.height).toBeGreaterThanOrEqual(48 * 0.6 - 0.5)     // a file node is 48 px high
    await expect(page.locator(".react-flow__minimap")).toBeVisible()
  })
})

test("a graph that fits the window has no map", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator('[data-testid="node"]')).toHaveCount(10)
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
})
