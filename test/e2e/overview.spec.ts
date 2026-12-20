import { expect, test } from "@playwright/test"

test("opens with one node per file", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator('[data-testid="node"][data-type="file"]')).toHaveCount(10)
  await expect(page.locator('[data-testid="node"][data-dim="true"]')).toHaveCount(0)
  await expect(page.getByTestId("node-count")).toContainText("10")
  await expect(page.getByTestId("search")).toHaveAttribute("placeholder", "Search: function, file, /api/users")
})

test("the page talks only to its own server and logs no errors", async ({ page }) => {
  const foreign: string[] = [], errors: string[] = []
  page.on("request", (r) => { if (!/^(http:\/\/127\.0\.0\.1:4599\/|data:|blob:)/.test(r.url())) foreign.push(r.url()) })
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  await page.goto("/")
  await expect(page.locator('[data-testid="node"]')).toHaveCount(10)
  expect(foreign).toEqual([])
  expect(errors).toEqual([])
})
