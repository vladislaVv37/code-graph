import { expect, test, type Page } from "@playwright/test"

test.use({ baseURL: "http://127.0.0.1:4596" })

const node = (page: Page, id: string) => page.locator(`[data-testid="node"][data-id="${id}"]`)

test("without git the snapshot is the earlier state: the panel names the reason and shows what the graph knows", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 12")
  await page.getByTestId("btn-changes").click()
  await expect(page.getByTestId("change-summary")).toContainText("Since the snapshot before: 3 added · 3 changed · 1 removed · 5 findings")
  await node(page, "src/services/user.js#listUsers").dblclick()
  const what = page.getByTestId("what-changed")
  await expect(what).toContainText("Line-by-line comparison needs a git commit. This base is a snapshot: it keeps the graph, not the code.")
  await expect(what).not.toContainText("Pick a commit")
  await expect(what).toContainText("listUsers(page)")
  await expect(what).toContainText("listUsers(page, size)")
  await expect(what).toContainText("was lines 5–7 (3 lines), now lines 4–6 (3 lines)")
  await expect(page.getByTestId("calls-removed")).toContainText("byName")
  await expect(page.locator('[data-testid="diff-line"]')).toHaveCount(0)
  await node(page, "src/db/users.js#findAll").dblclick()
  await expect(page.getByTestId("what-changed")).toContainText("The body changed. The signature, the description and the calls are the same.")
  await page.getByTestId("list-removed").getByTestId("list-row").click()
  await expect(page.getByTestId("removed-panel")).toContainText("The code of a removed function is shown only when you compare with a git commit.")
  await expect(page.getByTestId("removed-panel")).toContainText("Called by (1)")
})

test("after a refresh the start of the session can be picked, and nothing has changed since then", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 12")
  await page.getByTestId("btn-refresh").click()
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 12")              // the snapshot stays pinned
  const picker = page.getByTestId("base-picker")
  await picker.selectOption({ label: await picker.locator("option", { hasText: "start of the session" }).innerText() })
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 0")
  await page.getByTestId("btn-changes").click()
  await expect(page.getByTestId("change-summary")).toContainText("Since the start of the session: no function changed")
  await expect(page.getByTestId("changes-empty")).toContainText("No function was added or changed since the start of the session.")
})

test("a snapshot comparison never asks for earlier source, even for a removed function", async ({ page }) => {
  const earlier: string[] = []
  page.on("request", request => {
    const url = new URL(request.url())
    if (url.pathname === "/api/source" && url.searchParams.has("base")) earlier.push(request.url())
  })
  await page.goto("/")
  await expect(page.getByTestId("btn-changes")).toHaveText("Changes 12")
  await page.getByTestId("btn-changes").click()
  await node(page, "src/services/user.js#listUsers").dblclick()
  await expect(page.getByTestId("what-changed")).toContainText("listUsers(page)")
  await page.getByTestId("list-removed").getByTestId("list-row").click()
  await expect(page.getByTestId("removed-panel")).toContainText("Called by (1)")
  expect(earlier).toEqual([])
})
