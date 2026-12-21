// The generated project over the canvas budget (test/e2e/big-project.mjs), served on its own port by playwright.config.ts.
import { expect, test, type Locator, type Page } from "@playwright/test"

test.use({ baseURL: "http://127.0.0.1:4598" })

const node = (page: Page, id: string) => page.locator(`[data-testid="node"][data-id="${id}"]`)
let functions: Locator, count: Locator
test.beforeEach(({ page }) => {
  functions = page.locator('[data-testid="node"][data-type="function"]')
  count = page.getByTestId("node-count")
})

type Box = { x: number; y: number; width: number; height: number }
const INSET = 12                                                               // every drag starts and ends this far inside the canvas

/** One drag of the canvas by `step`, as a person would make it: it starts on the empty canvas where it can, not on a node and not on the map. */
async function dragBy(page: Page, step: { x: number; y: number }): Promise<void> {
  const pane = (await page.locator(".react-flow__pane").boundingBox())!
  const start = await page.evaluate(({ pane, inset, step }) => {
    const free = (x: number, y: number) => {
      const element = document.elementFromPoint(x, y)
      return element !== null && element.closest(".react-flow") !== null && element.closest(".react-flow__node, .react-flow__minimap") === null
    }
    const inside = (x: number, y: number) =>
      x >= pane.x + inset && x <= pane.x + pane.width - inset && y >= pane.y + inset && y <= pane.y + pane.height - inset
    const ideal = { x: pane.x + pane.width / 2 - step.x / 2, y: pane.y + pane.height / 2 - step.y / 2 }
    let best: { x: number; y: number } | undefined, distance = Infinity
    for (let x = pane.x + inset; x <= pane.x + pane.width - inset; x += 16) {
      for (let y = pane.y + inset; y <= pane.y + pane.height - inset; y += 16) {
        if (!inside(x + step.x, y + step.y) || !free(x, y)) continue
        const d = Math.hypot(x - ideal.x, y - ideal.y)
        if (d < distance) { best = { x, y }; distance = d }
      }
    }
    return best ?? ideal
  }, { pane, inset: INSET, step })
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + step.x, start.y + step.y, { steps: 8 })
  await page.mouse.up()
}

/** Drags the canvas, as a person would, until the node stands near the middle of the canvas. Selects nothing. */
async function dragIntoWindow(page: Page, id: string): Promise<void> {
  const strip = page.getByTestId("strip")
  const text = (await strip.textContent()) ?? ""
  const pane = (await page.locator(".react-flow__pane").boundingBox())!
  const middle = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 }
  const reach = { x: pane.width - 2 * INSET, y: pane.height - 2 * INSET }
  for (let drag = 0; ; drag++) {
    const box = (await node(page, id).boundingBox())!
    const dx = middle.x - (box.x + box.width / 2), dy = middle.y - (box.y + box.height / 2)
    if (Math.abs(dx) <= 150 && Math.abs(dy) <= 150) break
    expect(drag, `${id} did not come near the middle of the canvas`).toBeLessThan(40)
    await dragBy(page, { x: Math.max(-reach.x, Math.min(reach.x, dx)) * 0.9, y: Math.max(-reach.y, Math.min(reach.y, dy)) * 0.9 })
  }
  await expect(strip).toHaveText(text)                                         // the drags selected nothing
}

const canvasBox = async (page: Page): Promise<Box> => (await page.locator(".react-flow").boundingBox())!
const touches = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const within = (a: Box, b: Box) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height
/** Whether the whole box of the node lies inside the canvas. */
const inSight = async (page: Page, id: string) => within((await node(page, id).boundingBox())!, await canvasBox(page))
const transform = (page: Page) => page.locator(".react-flow__viewport").evaluate((e) => getComputedStyle(e).transform)

/** Drags the canvas to the right, as a person would, until no part of the node is left on it. Selects nothing. */
async function dragOutOfWindow(page: Page, id: string): Promise<void> {
  const strip = page.getByTestId("strip")
  const text = (await strip.textContent()) ?? ""
  for (let drag = 0; ; drag++) {
    const box = (await node(page, id).boundingBox())!, canvas = await canvasBox(page)
    if (!touches(box, canvas)) break
    expect(drag, `${id} did not leave the canvas`).toBeLessThan(10)
    await dragBy(page, { x: Math.min(canvas.width - 2 * INSET, canvas.x + canvas.width - box.x + 40), y: 0 })
  }
  await expect(strip).toHaveText(text)
}

/** Types the text into the search and picks the first hit, which must contain `hit`. */
async function pick(page: Page, text: string, hit: string): Promise<void> {
  await page.getByTestId("search").fill(text)
  await expect(page.getByTestId("search-hit").first()).toContainText(hit)
  await page.keyboard.press("Enter")
}

/** Records the corner of a node in every frame from now on. `worst()`: its largest distance, on either axis, from where it stood at the start, in px. */
async function watchCorner(page: Page, id: string): Promise<{ worst(): Promise<number> }> {
  const key = await page.evaluate((nodeId) => new Promise<string>((done) => {
    const corner = () => {
      const element = document.querySelector(`[data-testid="node"][data-id="${nodeId}"]`)
      if (!element) return undefined
      const r = element.getBoundingClientRect()
      return { x: r.x, y: r.y }
    }
    // waits until the node has stopped moving: the same corner in five frames in a row
    let last = corner(), still = 0
    const settle = () => {
      const now = corner()
      still = now && last && now.x === last.x && now.y === last.y ? still + 1 : 0
      last = now
      if (still < 5) return requestAnimationFrame(settle)
      const watches = ((window as any).__corners ??= {}) as Record<string, { start: { x: number; y: number }; seen: { x: number; y: number }[] }>
      const watch = { start: now!, seen: [] as { x: number; y: number }[] }
      const name = `${nodeId} ${Object.keys(watches).length}`
      watches[name] = watch
      const record = () => {
        const at = corner()
        if (at) watch.seen.push(at)
        requestAnimationFrame(record)
      }
      requestAnimationFrame(record)
      done(name)
    }
    requestAnimationFrame(settle)
  }), id)
  return {
    async worst() {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))   // two more frames
      const { start, seen } = await page.evaluate((name) => (window as any).__corners[name], key) as
        { start: { x: number; y: number }; seen: { x: number; y: number }[] }
      expect(seen.length).toBeGreaterThan(3)
      return Math.max(...seen.map((at) => Math.max(Math.abs(at.x - start.x), Math.abs(at.y - start.y))))
    },
  }
}

test("a project over the budget opens as a few folders, the small ones opened", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator('[data-testid="node"]')).toHaveCount(8)
  await expect(count).toHaveText("Nodes on canvas: 8")
  for (const id of ["folder:bigfile", "folder:chain", "folder:lib", "folder:wide", "folder:wide/callers",
    "file:bigfile/big.js", "file:bigfile/h.js", "file:wide/core.js"]) await expect(node(page, id)).toBeVisible()
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0)          // eight nodes are all in sight
})

test("a click on a folder selects everything inside; a double click opens it where it stands and closes it again", async ({ page }) => {
  await page.goto("/")
  const chain = node(page, "folder:chain")
  await chain.click()
  await expect(page.getByTestId("summary")).toContainText("chain/")
  await expect(chain).toHaveAttribute("data-dim", "false")
  await expect(node(page, "folder:lib")).toHaveAttribute("data-dim", "true")
  const beam = page.getByTestId("btn-beam")                                  // 420 nodes are selected: over the budget of a beam
  await expect(beam).toBeDisabled()
  await expect(beam).toHaveAttribute("title", "Select up to 40 nodes to show a full beam (420 selected)")
  const before = (await chain.boundingBox())!
  await chain.dblclick()
  await expect(node(page, "file:chain/m0.js")).toBeVisible()
  await expect(count).toHaveText("Nodes on canvas: 28")
  const opened = (await chain.boundingBox())!
  expect(Math.abs(opened.x - before.x)).toBeLessThan(1)
  expect(Math.abs(opened.y - before.y)).toBeLessThan(1)
  await chain.locator(".frame-title").dblclick()                             // the title: a double click on a file inside would open the file
  await expect(count).toHaveText("Nodes on canvas: 8")
  // the count follows the model at once, the canvas a layout later, when the frame is replaced by the folder node
  await expect(node(page, "file:chain/m0.js")).toHaveCount(0)
  const closed = (await chain.boundingBox())!
  expect(Math.abs(closed.x - before.x)).toBeLessThan(1)
  expect(Math.abs(closed.y - before.y)).toBeLessThan(1)
})

test("a file with more functions than the budget shows the first 40; a click brings the beam in and the clicked node stays", async ({ page }) => {
  await page.goto("/")
  await node(page, "file:bigfile/big.js").dblclick()
  await expect(functions).toHaveCount(40)                                    // f0 with four links, then f1 … f39 by line
  await expect(node(page, "more:file:bigfile/big.js")).toHaveText("160 more functions")
  await expect(count).toHaveText("Nodes on canvas: 49")                      // 8, the 40 functions and the "more" node
  await expect(node(page, "bigfile/big.js#f39")).toHaveCount(1)
  await expect(node(page, "bigfile/big.js#f199")).toHaveCount(0)
  await dragIntoWindow(page, "bigfile/big.js#f0")
  const corner = await watchCorner(page, "bigfile/big.js#f0")
  await node(page, "bigfile/big.js#f0").click()
  await expect(node(page, "bigfile/big.js#f199")).toHaveCount(1)             // the beam of f0 goes first
  await expect(node(page, "bigfile/big.js#f39")).toHaveCount(0)
  await expect(functions).toHaveCount(40)
  await expect(page.getByTestId("summary")).toContainText("f0")
  expect(await corner.worst()).toBeLessThan(1)
})

test("while a layout is on its way a notice stands over the picture, shown only after 0.3 s, and goes when the layout comes", async ({ page }) => {
  // from the start of the page: every element with data-testid="layout-pending" that is added, as it was at that moment
  await page.addInitScript(() => {
    const seen: { text: string | null; role: string | null; delay: string }[] = []
    ;(window as any).__layoutPending = seen
    new MutationObserver((records) => {
      for (const record of records) {
        for (const added of Array.from(record.addedNodes)) {
          if (!(added instanceof Element)) continue
          const element = added.matches('[data-testid="layout-pending"]') ? added : added.querySelector('[data-testid="layout-pending"]')
          if (element) seen.push({ text: element.textContent, role: element.getAttribute("role"), delay: getComputedStyle(element).animationDelay })
        }
      }
    }).observe(document, { childList: true, subtree: true })
  })
  const seen = () => page.evaluate(() => (window as any).__layoutPending as { text: string | null; role: string | null; delay: string }[])
  await page.goto("/")
  await expect(page.locator('[data-testid="node"]')).toHaveCount(8)
  expect(await seen()).toEqual([])                                           // the first layout keeps its own notice
  await node(page, "file:bigfile/big.js").dblclick()
  await expect(functions).toHaveCount(40)                                    // the new layout is drawn
  expect(await seen()).toEqual([{ text: "Laying out the view…", role: "status", delay: "0.3s" }])
  await expect(page.getByTestId("layout-pending")).toHaveCount(0)
})

test("a beam over the budget keeps the nearest functions between two 'more' nodes; a click on one draws 40 more nodes and it stays", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("n200")
  await page.keyboard.press("Enter")
  await expect(functions).toHaveCount(40)
  const up = node(page, "more:up"), down = node(page, "more:down")
  await expect(up).toHaveText("180 more above")
  await expect(down).toHaveText("180 more below")
  const top = async (id: string) => (await node(page, id).boundingBox())!.y
  const bottom = async (id: string) => { const b = (await node(page, id).boundingBox())!; return b.y + b.height }
  expect(await bottom("more:up")).toBeLessThanOrEqual(await top("chain/m9.js#n180"))        // above the first function
  expect(await top("more:down")).toBeGreaterThanOrEqual(await bottom("chain/m10.js#n219"))  // below the last one
  await dragIntoWindow(page, "more:up")
  const corner = await watchCorner(page, "more:up")
  await up.click()
  await expect(up).toHaveText("140 more above")
  await expect(functions).toHaveCount(80)
  await expect(node(page, "chain/m8.js#n179")).toHaveCount(1)
  expect(await corner.worst()).toBeLessThan(1)
})

test("the 'more' buttons of a beam are in the window when the beam opens; a click draws 40 more nodes", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("n200")
  await page.keyboard.press("Enter")
  await expect(functions).toHaveCount(40)
  await expect(page.getByTestId("more-up-button")).toBeInViewport()
  await expect(page.getByTestId("more-up-button")).toHaveText("180 more above")
  await expect(page.getByTestId("more-down-button")).toBeInViewport()
  await page.getByTestId("more-up-button").click()
  await expect(functions).toHaveCount(80)
  await expect(page.getByTestId("more-up-button")).toHaveText("140 more above")
})

test("a beam wider than the window opens on its target, at the readable zoom, with the map", async ({ page }) => {
  await page.goto("/")                                                       // the window of the browser tests is 1280 px wide
  await page.getByTestId("search").fill("core")
  await page.keyboard.press("Enter")
  await expect(functions).toHaveCount(41)                                    // core and its 40 callers: one over the budget
  await expect(node(page, "more:up")).toHaveCount(0)                         // a "more" node never stands for a single node
  const target = node(page, "wide/core.js#core")
  await expect.poll(async () => { const b = (await target.boundingBox())!; return Math.abs(b.x + b.width / 2 - 640) }).toBeLessThan(2)
  const zoom = await page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector(".react-flow__viewport")!).transform).a)
  expect(zoom).toBeCloseTo(0.6, 3)
  await expect(page.locator(".react-flow__minimap")).toBeVisible()
})

test("a function picked again in the search comes back into sight; a plain click after the drag does not move the view", async ({ page }) => {
  await page.goto("/")
  const core = "wide/core.js#core"
  await pick(page, "core", "function")
  await expect(functions).toHaveCount(41)
  await expect.poll(() => inSight(page, core)).toBe(true)
  await dragOutOfWindow(page, core)
  // a caller wholly in sight, clear of the map: a click on it selects it and leaves the view where the drag put it
  const caller = await functions.evaluateAll((elements) => {
    const canvas = document.querySelector(".react-flow")!.getBoundingClientRect()
    const map = document.querySelector(".react-flow__minimap")?.getBoundingClientRect()
    const clear = (r: DOMRect) => r.left >= canvas.left && r.top >= canvas.top && r.right <= canvas.right && r.bottom <= canvas.bottom
      && !(map && r.right > map.left && r.left < map.right && r.bottom > map.top && r.top < map.bottom)
    return elements.find((e) => e.getAttribute("data-id") !== "wide/core.js#core" && clear(e.getBoundingClientRect()))?.getAttribute("data-id")
  })
  expect(caller).toBeTruthy()
  const dragged = await transform(page)
  await node(page, caller!).click()
  await expect(page.getByTestId("summary")).toContainText(caller!.slice(caller!.indexOf("#") + 1))
  await page.waitForTimeout(500)
  expect(await transform(page)).toBe(dragged)
  await pick(page, "core", "function")
  await expect.poll(() => inSight(page, core)).toBe(true)
})

test("a function picked again in the search comes back into sight beside the code panel", async ({ page }) => {
  await page.goto("/")
  const core = "wide/core.js#core"
  await pick(page, "core", "function")
  await expect(functions).toHaveCount(41)
  await expect.poll(() => inSight(page, core)).toBe(true)
  await node(page, core).dblclick()
  const panel = page.getByTestId("code-panel")
  await expect(panel).toContainText("wide/core.js:1")
  await expect.poll(() => inSight(page, core)).toBe(true)                    // the canvas has shrunk beside the panel
  await dragOutOfWindow(page, core)
  await pick(page, "core", "function")
  await expect.poll(() => inSight(page, core)).toBe(true)
  await expect(panel).toBeVisible()
})

test("an entry point picked again in the search comes back into sight", async ({ page }) => {
  await page.goto("/")                                                       // "worker": the entry point of n399 (test/e2e/big-project.mjs)
  const n399 = "chain/m19.js#n399"
  await pick(page, "worker", "custom")
  await expect(page.getByTestId("trail-node")).toHaveAttribute("data-id", n399)
  await page.getByTestId("mode-beam").click()
  await expect(page.getByTestId("crumb-beam")).toContainText("worker")
  await expect(node(page, n399)).toHaveCount(1)
  await expect.poll(() => inSight(page, n399)).toBe(true)
  await dragOutOfWindow(page, n399)
  await pick(page, "worker", "custom")
  await expect(page.getByTestId("trail-node")).toHaveAttribute("data-id", n399)
  await expect(page.getByTestId("trail-node")).toBeInViewport()
})

test("collapse all returns to the folders the overview opens by itself", async ({ page }) => {
  await page.goto("/")
  await node(page, "file:bigfile/h.js").dblclick()
  await expect(count).toHaveText("Nodes on canvas: 11")                      // h0, h1, h2
  await node(page, "folder:lib").dblclick()
  await expect(count).toHaveText("Nodes on canvas: 111")
  await expect(page.locator(".react-flow__minimap")).toBeVisible()           // a hundred files are not all in sight
  await page.getByTestId("btn-collapse-all").click()
  await expect(count).toHaveText("Nodes on canvas: 8")
  await expect(node(page, "file:wide/core.js")).toBeVisible()                // `wide` and `bigfile` stay open
  await expect(node(page, "file:bigfile/h.js")).toBeVisible()
  await expect(node(page, "file:lib/l0.js")).toHaveCount(0)
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0)
})

test("an opened folder of files that nothing links stands in rows, not in one line", async ({ page }) => {
  await page.goto("/")
  await node(page, "folder:lib").dblclick()
  await expect(count).toHaveText("Nodes on canvas: 108")
  await expect(node(page, "file:lib/l99.js")).toHaveCount(1)
  const zoom = await page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector(".react-flow__viewport")!).transform).a)
  const frame = (await node(page, "folder:lib").boundingBox())!
  expect(frame.width / zoom).toBeLessThanOrEqual(1600 + 28 + 1)               // rows of up to 1600 px and the frame's padding
  const centres = await page.locator('[data-testid="node"][data-id^="file:lib/"]')
    .evaluateAll((elements) => elements.map((el) => { const r = el.getBoundingClientRect(); return r.y + r.height / 2 }))
  const rows: number[] = []
  let last = -Infinity
  for (const y of centres.map((y) => y / zoom).sort((a, b) => a - b)) {
    if (y - last > 2) rows.push(0)
    rows[rows.length - 1]++
    last = y
  }
  expect(rows).toEqual([12, 12, 12, 12, 12, 12, 12, 12, 4])                  // a hundred files of 97 px, twelve to a row
  await expect(page.locator(".react-flow__edge")).toHaveCount(2)             // big.js -> h.js and callers -> core.js: what holds the rows is not drawn
})

test("a file inside a collapsed folder is picked in the search: its folder is lit and tells how much of the beam it holds", async ({ page }) => {
  await page.goto("/")
  await page.getByTestId("search").fill("c7.js")                             // six files match; wide/callers/c7.js is the first hit
  await expect(page.getByTestId("search-hit").first()).toContainText("wide/callers/c7.js")
  await page.keyboard.press("Enter")
  await expect(page.getByTestId("summary")).toContainText("wide/callers/c7.js")
  const callers = node(page, "folder:wide/callers")
  await expect(callers).toHaveAttribute("data-dim", "false")
  await expect(callers).toContainText("in beam: 2")                          // caller7 and the <module> node of its file
  await expect(node(page, "file:wide/core.js")).toHaveAttribute("data-dim", "false")       // caller7 calls core
  await expect(node(page, "folder:lib")).toHaveAttribute("data-dim", "true")
  await expect(node(page, "folder:chain")).toHaveAttribute("data-dim", "true")
})
