import { expect, test, type Page } from "@playwright/test"

test.use({ baseURL: "http://127.0.0.1:4597" })

const node = (page: Page, id: string) => page.locator(`[data-testid="node"][data-id="${id}"]`)
const functions = (page: Page) => page.locator('[data-testid="node"][data-type="function"]')
const open = async (page: Page) => {
  await page.goto("/")
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 12")
  await page.getByTestId("btn-changes").click()
}

test("the first picture comes before the comparison is asked for", async ({ page }) => {
  const asked: string[] = []
  page.on("request", (request) => asked.push(new URL(request.url()).pathname))
  await page.goto("/")
  await expect(page.locator('[data-testid="node"]').first()).toBeVisible()
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 12")
  const first = asked.findIndex((path) => path === "/api/bases" || path === "/api/changes")
  expect(first).toBeGreaterThan(0)
  expect(asked.slice(first).filter((path) => /\.(js|css)$/.test(path))).toEqual([])   // every script and style of the first picture was asked for before
  expect(await page.getByTestId("btn-changes").getAttribute("aria-pressed")).toBe("false")
  await expect(page.locator('[data-testid="sign"]')).toHaveCount(0)
})

test("the button opens the view 'Changes': the summary, the changed functions with their signs, the new link", async ({ page }) => {
  await open(page)
  await expect(page.getByTestId("crumb-changes")).toHaveAttribute("aria-current", "page")
  await expect(page.getByTestId("change-summary")).toContainText("Since HEAD: 3 added · 3 changed · 1 removed · 5 findings")
  await expect(page.getByTestId("change-summary")).toContainText(/Affected: 1 entry point and \d+ functions?/)
  await expect(functions(page)).toHaveCount(6)
  await expect(node(page, "src/services/user.js#formatDate")).toHaveAttribute("data-status", "added")
  await expect(node(page, "src/services/user.js#formatDate")).toHaveAttribute("data-no-callers", "sure")
  await expect(node(page, "src/services/user.js#formatDate").getByTestId("sign")).toHaveText("+")
  await expect(node(page, "src/db/users.js#findAll")).toHaveAttribute("data-status", "changed")
  await expect(node(page, "src/db/users.js#findAll").getByTestId("sign")).toHaveText("~")
  await expect(page.locator(".react-flow__edge.added")).not.toHaveCount(0)
  await expect(page.getByTestId("list-findings").getByTestId("list-row")).toHaveCount(4)
  await expect(page.getByTestId("list-possibly-unused")).toContainText("Possibly unused (1)")
})

test("the overview carries the marks, and a click on the cycle shows its two files joined by the new import", async ({ page }) => {
  await open(page)
  await page.getByTestId("list-findings").getByTestId("list-row").first().click()
  await expect(page.getByTestId("crumb-overview")).toHaveAttribute("aria-current", "page")
  await expect(node(page, "file:src/db/users.js")).toBeInViewport()
  await expect(node(page, "file:src/services/user.js")).toBeInViewport()
  await expect(node(page, "file:src/services/user.js")).toHaveAttribute("data-alert", "true")
  await expect(node(page, "file:src/services/user.js").getByTestId("marks")).toHaveText(/\+2.*~1.*!/)
  await expect(page.locator(".react-flow__edge.alert")).not.toHaveCount(0)
  // the list takes its column away with it, so the picture is compared by the offset between two of its nodes
  const offset = async () => {
    const a = (await node(page, "file:src/main.js").boundingBox())!, b = (await node(page, "file:src/db/users.js").boundingBox())!
    return [Math.round(b.x - a.x), Math.round(b.y - a.y), Math.round(a.width), Math.round(b.width)]
  }
  const before = await offset()
  await page.getByTestId("btn-changes").click()                                   // the marks go, the layout stays
  await expect(page.locator('[data-testid="marks"]')).toHaveCount(0)
  expect(await offset()).toEqual(before)
})

test("the panel of a changed function compares the lines and lists the calls it gained and lost", async ({ page }) => {
  await open(page)
  await node(page, "src/services/user.js#listUsers").dblclick()
  await expect(page.getByTestId("tab-changes")).toHaveAttribute("aria-selected", "true")
  await expect(page.locator('[data-testid="diff-line"][data-kind="removed"]').first()).toContainText("export function listUsers(page) {")
  await expect(page.locator('[data-testid="diff-line"][data-kind="added"]').first()).toContainText("export function listUsers(page, size) {")
  await expect(page.getByTestId("calls-added")).toContainText("findPaged")
  await expect(page.getByTestId("calls-removed")).toContainText("byName")
  await page.getByTestId("tab-code").click()
  await expect(page.getByTestId("code-panel").locator("pre.code")).toContainText("return findPaged(page).slice(0, size)")
})

test("a removed function opens from the list with its earlier code", async ({ page }) => {
  await open(page)
  await page.getByTestId("list-removed").getByTestId("list-row").click()
  await expect(page.getByTestId("removed-panel")).toContainText("was in src/services/user.js, lines 9–11")
  await expect(page.getByTestId("removed-panel")).toContainText("Called by (1)")
  await expect(page.getByTestId("removed-panel").locator("pre.code")).toContainText("export function legacyList() {")
})

test("another earlier state gives another report; a saved snapshot joins the list", async ({ page }) => {
  await open(page)
  const picker = page.getByTestId("base-picker")
  await expect(picker.locator("option")).toContainText(["Default", /^HEAD \([0-9a-f]{7}\)$/, /^[0-9a-f]{7} Add the users app$/])
  await picker.selectOption({ label: await picker.locator("option").nth(2).innerText() })
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 13")
  await expect(page.getByTestId("list-removed").getByTestId("list-row")).toHaveCount(2)
  await page.getByTestId("btn-snapshot").click()
  await expect(page.getByTestId("notice")).toContainText("Saved snapshot")
  await expect(picker.locator("option")).toContainText([/^snapshot /])
})

test("picking a commit after another tab refreshed the graph finishes the comparison", async ({ page }) => {
  await open(page)
  const refreshed = await page.request.post("/api/reindex")
  expect(refreshed.ok()).toBe(true)
  await page.getByTestId("base-picker").selectOption({ index: 2 })
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 13")
  await expect(page.getByTestId("list-removed")).toContainText("oldHelper")
})

test("the keyboard switches between the code and the comparison without fetching the earlier text again", async ({ page }) => {
  let reads = 0
  page.on("request", request => {
    const url = new URL(request.url())
    if (url.pathname === "/api/source" && url.searchParams.has("base")) reads++
  })
  await open(page)
  await node(page, "src/services/user.js#listUsers").dblclick()
  const what = page.getByTestId("tab-changes"), code = page.getByTestId("tab-code")
  await expect(page.getByTestId("diff-line").first()).toBeVisible()
  await what.press("ArrowLeft")
  await expect(code).toBeFocused()
  await expect(code).toHaveAttribute("aria-selected", "true")
  await code.press("End")
  await expect(what).toBeFocused()
  await expect(page.getByTestId("diff-line").first()).toBeVisible()
  expect(reads).toBe(1)
})

test("a comparison can be retried and a failed save leaves the report on screen", async ({ page }) => {
  await page.route("**/api/changes", route => route.fulfill({ status: 500, json: { error: "Try later" } }), { times: 1 })
  await page.goto("/")
  await expect(page.getByRole("alert")).toContainText("The comparison failed: Try later")
  const button = page.getByTestId("btn-changes")
  await expect(button).toHaveText("Compare again")
  await button.click()
  await expect(button).toHaveText("Changes 12")
  await button.click()
  await page.route("**/api/snapshots", route => route.fulfill({ status: 500, json: { error: "No space" } }))
  await page.getByTestId("btn-snapshot").click()
  await expect(page.getByRole("alert")).toContainText("The snapshot was not saved: No space")
  await expect(page.getByTestId("change-summary")).toContainText("Since HEAD")
})
