import { expect, test, type Page } from "@playwright/test"

const node = (page: Page, id: string) => page.locator(`[data-testid="node"][data-id="${id}"]`)

test("search leads to the full beam and back to the overview", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("priceOf")
  await expect(page.getByTestId("search-hit").first()).toContainText("priceOf")
  await page.keyboard.press("Enter")
  await expect(page.locator('[data-testid="node"][data-id="entry:route:GET /items"]')).toBeVisible()
  await expect(page.locator('[data-testid="node"][data-type="function"]')).toHaveCount(8)
  await expect(page.getByTestId("summary")).toContainText("Affected: 3 entry points and 4 functions")
  await page.getByTestId("crumb-overview").click()
  await expect(page.locator('[data-testid="node"][data-type="file"]')).toHaveCount(10)
  await expect(page.getByTestId("summary")).toBeHidden()
})

test("a route path finds its entry point; the beam button works from a selection", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("/items")
  await expect(page.getByTestId("search-hit").first()).toContainText("GET /items")
  await page.getByTestId("search").fill("")
  await page.locator('[data-testid="node"][data-id="file:src/cart.js"]').click()
  await page.getByTestId("btn-beam").click()
  await expect(page.locator('[data-testid="node"][data-id="src/price.js#priceOf"]')).toBeVisible()
})

test("arrow keys move the mark through the hits and Enter picks the marked one", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("price")                   // priceOf, src/price.js, test/price.test.js
  const hits = page.getByTestId("search-hit")
  await expect(hits).toHaveCount(3)
  await expect(hits.nth(0)).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("ArrowDown")
  await expect(hits.nth(1)).toHaveAttribute("aria-selected", "true")
  await expect(hits.nth(0)).toHaveAttribute("aria-selected", "false")
  await expect(hits.nth(1)).toContainText("src/price.js")
  await page.keyboard.press("Enter")                               // a file: the overview with the file selected
  await expect(page.getByTestId("summary")).toContainText("src/price.js")
  await expect(page.locator('[data-testid="node"][data-type="file"]')).toHaveCount(10)
  await expect(page.getByTestId("search")).toHaveValue("")
  await expect(hits).toHaveCount(0)
})

test("the arrows stop at the first and at the last hit", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("price")                   // priceOf, src/price.js, test/price.test.js
  const hits = page.getByTestId("search-hit")
  await expect(hits).toHaveCount(3)
  await page.keyboard.press("ArrowUp")
  await expect(hits.nth(0)).toHaveAttribute("aria-selected", "true")
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown")
  await expect(hits.nth(2)).toHaveAttribute("aria-selected", "true")
  await expect(hits.nth(0)).toHaveAttribute("aria-selected", "false")
  await page.keyboard.press("Enter")                               // the marked hit is the one that is picked
  await expect(page.getByTestId("summary")).toContainText("test/price.test.js")
})

test("a text that finds nothing says so; Esc leaves the field and keeps the selection", async ({ page }) => {
  await page.goto("/")
  await page.locator('[data-testid="node"][data-id="file:src/cart.js"]').click()
  await expect(page.getByTestId("summary")).toBeVisible()
  await page.keyboard.press("/")                                   // the focus is not in a field: "/" moves it to the search
  await expect(page.getByTestId("search")).toBeFocused()
  await page.keyboard.type("zzzz")
  await expect(page.getByTestId("search")).toHaveValue("zzzz")     // the "/" itself was not typed
  await expect(page.getByText("Nothing found for: zzzz")).toBeVisible()
  await expect(page.getByTestId("search-hit")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("search")).not.toBeFocused()
  await expect(page.getByText("Nothing found for: zzzz")).toHaveCount(0)
  await expect(page.getByTestId("summary")).toBeVisible()          // Esc in the field did not clear the selection
})

test("entry points stand in the top row", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("priceOf")
  await page.keyboard.press("Enter")
  const entries = page.locator('[data-testid="node"][data-type="entry"]')
  const functions = page.locator('[data-testid="node"][data-type="function"]')
  await expect(entries).toHaveCount(3)
  await expect(functions).toHaveCount(8)
  const lowestEntry = Math.max(...await entries.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom)))
  const highestFunction = Math.min(...await functions.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top)))
  expect(lowestEntry).toBeLessThan(highestFunction)
})

test("a hit tells what it is and where; the field is a combobox over a listbox; a click picks a hit", async ({ page }) => {
  await page.goto("/")
  const search = page.getByTestId("search")
  await expect(search).toHaveAttribute("role", "combobox")
  await expect(search).toHaveAttribute("aria-expanded", "false")
  await search.fill("priceOf")
  const first = page.getByTestId("search-hit").first()
  await expect(first).toContainText("priceOf")
  await expect(first).toContainText("src/price.js:3")
  await expect(first).toContainText("function")
  await expect(first).toHaveAttribute("role", "option")
  await expect(search).toHaveAttribute("aria-expanded", "true")
  await expect(search).toHaveAttribute("aria-controls", (await page.getByRole("listbox").getAttribute("id"))!)
  await expect(search).toHaveAttribute("aria-activedescendant", (await first.getAttribute("id"))!)

  await search.fill("/items")
  await expect(page.getByTestId("search-hit").first()).toContainText("GET /items")
  await expect(page.getByTestId("search-hit").first()).toContainText("server.js:4")
  await expect(page.getByTestId("search-hit").first()).toContainText("route")
  await search.fill("src/price.js")
  await expect(page.getByTestId("search-hit").first()).toContainText("file")

  await search.fill("priceOf")
  await page.getByTestId("search-hit").first().click()             // the mouse picks the hit under the pointer
  await expect(node(page, "entry:script:server.js")).toBeVisible()
  await expect(search).toHaveValue("")
  await expect(search).not.toBeFocused()
  await expect(search).toHaveAttribute("aria-expanded", "false")
})

test("Enter on a text that finds nothing changes nothing; a slash typed in the field stays in the field", async ({ page }) => {
  await page.goto("/")
  const search = page.getByTestId("search")
  await search.fill("zzzz")
  await page.keyboard.press("Enter")
  await expect(search).toHaveValue("zzzz")
  await expect(search).toBeFocused()
  await expect(page.getByText("Nothing found for: zzzz")).toBeVisible()
  await expect(page.locator('[data-testid="node"][data-type="file"]')).toHaveCount(10)
  await search.fill("a")
  await page.keyboard.press("/")                                   // the focus is in a field: the key is typed as usual
  await expect(search).toHaveValue("a/")
})

test("Ctrl+K moves the focus into the search from the canvas and from inside the field", async ({ page }) => {
  await page.goto("/")
  const search = page.getByTestId("search")
  await node(page, "file:src/cart.js").click()
  await page.keyboard.press("Control+K")
  await expect(search).toBeFocused()
  await page.keyboard.type("price")
  await page.keyboard.press("Control+K")                           // already in the field: the text is selected, a new query replaces it
  await expect(search).toBeFocused()
  await page.keyboard.type("hub")
  await expect(search).toHaveValue("hub")
})

test.describe("inside a beam", () => {
  test("the crumb names the target; a click dims by its own radius; a frame stays open; the beam button re-centres the beam", async ({ page }) => {
    await page.goto("/")
    await expect(page.getByTestId("crumb-overview")).toHaveJSProperty("tagName", "SPAN")     // plain text in the overview
    await page.getByTestId("search").fill("priceOf")
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("crumb-overview")).toHaveJSProperty("tagName", "BUTTON")
    await expect(page.getByTestId("crumb-overview")).toHaveText("Overview")
    await expect(page.getByTestId("crumb-beam")).toHaveText("beam of priceOf")
    await expect(page.locator('[data-testid="node"][data-dim="true"]')).toHaveCount(0)

    await node(page, "src/cart.js#total").click()                  // the beam stays; the shadow follows the click
    await expect(page.getByTestId("summary")).toContainText("total")
    await expect(node(page, "src/items.js#listItems")).toHaveAttribute("data-dim", "true")
    await expect(node(page, "entry:route:GET /items")).toHaveAttribute("data-dim", "true")
    await expect(node(page, "src/price.js#priceOf")).toHaveAttribute("data-dim", "false")
    await expect(node(page, "entry:script:bin/report.js")).toHaveAttribute("data-dim", "false")
    await expect(page.getByTestId("crumb-beam")).toHaveText("beam of priceOf")

    await node(page, "file:src/price.js").dblclick({ position: { x: 12, y: 10 } })           // the title row of a frame
    await expect(node(page, "src/price.js#priceOf")).toBeVisible()                           // the beam's frames do not close
    await expect(page.locator('[data-testid="node"][data-type="function"]')).toHaveCount(8)

    await node(page, "src/cart.js#total").click()
    await page.getByTestId("btn-beam").click()                     // the full beam of the selection
    await expect(page.getByTestId("crumb-beam")).toHaveText("beam of total")
    await expect(page.locator('[data-testid="node"][data-type="function"]')).toHaveCount(5)  // total, report, priceOf, base, round
    await expect(page.locator('[data-testid="node"][data-dim="true"]')).toHaveCount(0)

    await page.keyboard.press("Escape")                            // no selection: nothing is dimmed, the beam stays
    await expect(page.getByTestId("summary")).toBeHidden()
    await expect(page.locator('[data-testid="node"][data-type="function"]')).toHaveCount(5)
  })

  test("a click on an entry opens its trail, then the full beam of its functions", async ({ page }) => {
    await page.goto("/")
    await page.getByTestId("search").fill("priceOf")
    await page.keyboard.press("Enter")
    await node(page, "entry:route:GET /items").click()
    await expect(page.getByTestId("trail-entry")).toContainText("GET /items")
    await expect(page.getByTestId("trail-node")).toHaveAttribute("data-id", "src/items.js#listItems")
    await page.getByTestId("mode-beam").click()
    await expect(page.getByTestId("summary")).toContainText("listItems")
    await expect(node(page, "src/items.js#listItems")).toHaveAttribute("data-dim", "false")
    await expect(node(page, "src/price.js#priceOf")).toHaveAttribute("data-dim", "false")      // listItems calls it
    await expect(node(page, "src/cart.js#total")).toHaveCount(0)
    await expect(node(page, "entry:route:GET /items")).toHaveAttribute("data-dim", "false")
    await expect(node(page, "entry:script:server.js")).toHaveAttribute("data-dim", "false")   // its module calls listItems
    await expect(node(page, "entry:script:bin/report.js")).toHaveCount(0)
  })
})

test("after Esc in a beam the target keeps its mark", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("priceOf")
  await page.keyboard.press("Enter")
  const target = page.locator('[data-testid="node"][data-id="src/price.js#priceOf"]')
  await expect(target).toHaveClass(/\btarget\b/)
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("summary")).toHaveCount(0)
  await expect(target).toHaveClass(/\btarget\b/)
  await expect(page.locator('[data-testid="node"][data-dim="true"]')).toHaveCount(0)
})
