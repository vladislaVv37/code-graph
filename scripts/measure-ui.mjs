// Browser timings and canvas facts on a project:
//   node scripts/measure-ui.mjs <project folder> [--port 4610] [--runs 3] [--shots .tmp/shots] [--out .tmp/report.txt]
// Starts `node dist/cli/main.js serve <folder> --no-open --port <port>` (build first), drives Chromium through
// @playwright/test and stops the server and the browser when it ends. Every timing is the median of `--runs` runs, one
// server at a time. The first run also records the facts of the canvas (sizes at zoom 1, rows, nodes in the window) and,
// with `--shots`, takes the screenshots `ui-<project>-*.png`. With `--out` every line of the report is also written to
// that file, created anew at the start (errors go to the terminal only). Reads the project, writes only the screenshots
// and the report file. The report names the folder of the project and its functions, and the screenshots show its code:
// look at them before you pass them on. A project without a function outside test files ends with exit code 2.
import { spawn } from "node:child_process"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { chromium } from "@playwright/test"
import { blastRadius } from "../dist/core/graph/blast.js"
import { fileView } from "../dist/core/graph/fileView.js"
import { buildIndex, byCode } from "../dist/core/graph/index.js"

const REPO = fileURLToPath(new URL("..", import.meta.url))
const WINDOW = { width: 1280, height: 720 }      // the window of the browser tests
const ROW_SLACK = 2                              // px at zoom 1: nodes whose vertical centres are this close stand in one row
const TIMEOUT = 120_000

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string", default: "4610" }, runs: { type: "string", default: "3" }, shots: { type: "string" }, out: { type: "string" },
  },
})
if (positionals.length !== 1) {
  process.stderr.write("Usage: node scripts/measure-ui.mjs <project folder> [--port 4610] [--runs 3] [--shots dir] [--out file]\n")
  process.exit(1)
}
const dir = resolve(positionals[0])
const project = basename(dir)
const port = Number(values.port), runs = Number(values.runs)
const shotsDir = values.shots && resolve(values.shots)
if (shotsDir) mkdirSync(shotsDir, { recursive: true })
const outFile = values.out && resolve(values.out)
if (outFile) {
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, "")
}

const now = () => performance.timeOrigin + performance.now()
/** The middle value; for an even count the mean of the two middle values. */
const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b)
  const half = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}
const round = (x) => Math.round(x)
/** A line of the report: to the terminal and, with `--out`, to the file as it is printed. */
const print = (line) => {
  process.stdout.write(line + "\n")
  if (outFile) appendFileSync(outFile, line + "\n")
}

// ---------- the server ----------

/** Starts the server; `url` resolves when it prints its address and rejects when it exits or does not print it within TIMEOUT. */
function startServer() {
  const startedAt = now()
  const child = spawn(process.execPath, ["dist/cli/main.js", "serve", dir, "--no-open", "--port", String(port)],
    { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] })
  let out = "", err = ""
  const url = new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`the server did not print its address within ${TIMEOUT / 1000} s`)), TIMEOUT)
    child.stdout.on("data", (chunk) => {
      out += chunk
      const found = out.match(/running at (http:\/\/\S+)/)
      if (found) {
        clearTimeout(timer)
        done(found[1].endsWith("/") ? found[1] : found[1] + "/")
      }
    })
    child.stderr.on("data", (chunk) => { err += chunk })
    child.on("exit", (code) => {
      clearTimeout(timer)
      fail(new Error(`the server exited with code ${code}: ${err.trim()}`))
    })
  })
  return { child, startedAt, url }
}

async function stopServer(server) {
  if (server.child.exitCode !== null) return
  const exited = new Promise((done) => server.child.once("exit", done))
  server.child.kill()
  await exited
}

// ---------- what to measure, from the graph the server holds ----------

/** Undefined when the project has no function outside test files: there is nothing to measure then. */
function plan(graph) {
  const index = buildIndex(graph)
  const inTests = (id) => index.fileByPath.get(index.nodeById.get(id).file)?.isTest ?? false
  // the function with the largest beam: the nodes above and below it outside test files, each counted once (a node
  // on a cycle through the function is on both sides); the smallest id wins a tie
  const beamIds = (radius) => new Set([...radius.upstream, ...radius.downstream].map((n) => n.id))
  let best
  for (const node of [...graph.nodes].sort((a, b) => byCode(a.id, b.id))) {
    if (node.kind === "module" || inTests(node.id)) continue
    const radius = blastRadius(index, [node.id])
    const size = [...beamIds(radius)].filter((id) => !inTests(id)).length
    if (!best || size > best.size) best = { node, size, radius }
  }
  if (!best) return undefined
  // the node clicked for "click to shadow": a direct caller; a function nobody calls (a React render method) has none,
  // and then a direct callee stands in for it. Outside test files and sure links first, then by id.
  const nextTo = (side) => side.filter((n) => n.distance === 1)
    .sort((a, b) => Number(inTests(a.id)) - Number(inTests(b.id)) || Number(a.viaUnsure) - Number(b.viaUnsure) || byCode(a.id, b.id))
  const clickedSide = best.radius.upstream.length > 0 ? "caller" : "callee"
  const callers = nextTo(clickedSide === "caller" ? best.radius.upstream : best.radius.downstream)
  const direct = new Map()
  for (const file of graph.files) {
    const folder = file.path.slice(0, Math.max(0, file.path.lastIndexOf("/")))
    if (folder !== "") direct.set(folder, (direct.get(folder) ?? 0) + 1)
  }
  const folders = [...direct].sort((a, b) => b[1] - a[1] || byCode(a[0], b[0])).slice(0, 3).map(([path, files]) => ({ path, files }))
  const files = [...fileView(index).files].sort((a, b) => b.functions - a.functions || byCode(a.path, b.path)).slice(0, 3)
    .map((f) => ({ path: f.path, inFile: f.functions }))
  return {
    target: best.node, beamSize: best.size,
    beamAll: beamIds(best.radius).size,
    callers: callers.map((c) => c.id), clickedSide, folders, files,
  }
}

// ---------- the page ----------

const quoted = (id) => `"${id.replace(/["\\]/g, "\\$&")}"`
const nodeOf = (page, id) => page.locator(`[data-testid="node"][data-id=${quoted(id)}]`)

/** Every canvas node with its box in the window, the zoom, the window of the canvas, the count in the header, the map. */
const snapshot = (page) => page.evaluate(() => {
  const viewport = document.querySelector(".react-flow__viewport")
  const zoom = viewport ? new DOMMatrix(getComputedStyle(viewport).transform).a : 1
  const pane = document.querySelector(".react-flow").getBoundingClientRect()
  const nodes = [...document.querySelectorAll('[data-testid="node"]')].map((el) => {
    const r = el.getBoundingClientRect()
    return { id: el.dataset.id, type: el.dataset.type, frame: el.classList.contains("frame"), x: r.x, y: r.y, w: r.width, h: r.height }
  })
  const count = Number((document.querySelector('[data-testid="node-count"]')?.textContent ?? "").replace(/\D+/g, ""))
  return {
    zoom, nodes, count, map: document.querySelector(".react-flow__minimap") !== null,
    pane: { x: pane.x, y: pane.y, w: pane.width, h: pane.height },
  }
})

/** Waits until the canvas draws the model the header counts (and, with `frame`, that node is drawn as a frame), then two more frames. */
async function settled(page, frame = null) {
  await page.waitForFunction((frame) => {
    const nodes = [...document.querySelectorAll('[data-testid="node"]')]
    const count = Number((document.querySelector('[data-testid="node-count"]')?.textContent ?? "").replace(/\D+/g, ""))
    return nodes.length > 0 && nodes.length === count
      && (frame === null || nodes.some((el) => el.dataset.id === frame && el.classList.contains("frame")))
  }, frame, { timeout: TIMEOUT, polling: "raf" })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

/**
 * Facts of the drawn content at zoom 1: its size, how many nodes are in the window, the largest row.
 * With `frame`: the nodes inside that frame, the frame's size and the largest row inside it; undefined when the
 * canvas does not draw that frame (the overview of a small project draws no folders).
 * A row: the nodes of one frame, or of the top level, whose vertical centres are within ROW_SLACK px of each other.
 */
function factsOf(snap, frame) {
  const z = snap.zoom
  const all = snap.nodes.map((n) => ({ ...n, cx: n.x / z, cy: n.y / z, cw: n.w / z, ch: n.h / z }))
  const inside = (a, b) => a !== b && a.cx >= b.cx - 0.5 && a.cy >= b.cy - 0.5 && a.cx + a.cw <= b.cx + b.cw + 0.5 && a.cy + a.ch <= b.cy + b.ch + 0.5
  for (const n of all) {
    let parent
    for (const f of all) if (f.frame && inside(n, f) && (!parent || f.cw * f.ch < parent.cw * parent.ch)) parent = f
    n.parent = parent?.id ?? ""
  }
  const scopeFrame = frame && all.find((n) => n.id === frame && n.frame)
  if (frame && !scopeFrame) return undefined
  const list = scopeFrame ? all.filter((n) => inside(n, scopeFrame)) : all
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const n of scopeFrame ? [scopeFrame] : list) {
    left = Math.min(left, n.cx); top = Math.min(top, n.cy); right = Math.max(right, n.cx + n.cw); bottom = Math.max(bottom, n.cy + n.ch)
  }
  const groups = new Map()
  for (const n of list) groups.set(n.parent, [...(groups.get(n.parent) ?? []), n.cy + n.ch / 2])
  let row = 0
  for (const centres of groups.values()) {
    centres.sort((a, b) => a - b)
    for (let i = 0, j = 0; i < centres.length; i++) {
      while (centres[i] - centres[j] > ROW_SLACK) j++
      row = Math.max(row, i - j + 1)
    }
  }
  const p = snap.pane
  const whole = (n) => n.x >= p.x - 0.5 && n.y >= p.y - 0.5 && n.x + n.w <= p.x + p.w + 0.5 && n.y + n.h <= p.y + p.h + 0.5
  const some = (n) => n.x < p.x + p.w && n.y < p.y + p.h && n.x + n.w > p.x && n.y + n.h > p.y
  const raw = snap.nodes.filter((n) => list.some((l) => l.id === n.id))
  return {
    nodes: list.length, functions: list.filter((n) => n.type === "function").length,
    width: round(right - left), height: round(bottom - top), zoom: Number(z.toFixed(3)), row,
    inWindow: raw.filter(whole).length, partlyInWindow: raw.filter((n) => some(n) && !whole(n)).length, map: snap.map,
  }
}

/** Drags the canvas, as a person would, until the node stands near the middle of the canvas (after dragIntoWindow in big.spec.ts). */
async function dragIntoWindow(page, id) {
  const pane = await page.locator(".react-flow__pane").boundingBox()
  const inset = 12
  const middle = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 }
  const reach = { x: pane.width - 2 * inset, y: pane.height - 2 * inset }
  for (let drag = 0; ; drag++) {
    const box = await nodeOf(page, id).boundingBox()
    const dx = middle.x - (box.x + box.width / 2), dy = middle.y - (box.y + box.height / 2)
    if (Math.abs(dx) <= 150 && Math.abs(dy) <= 150) return
    if (drag >= 60) throw new Error(`${id} did not come near the middle of the canvas`)
    const step = { x: Math.max(-reach.x, Math.min(reach.x, dx)) * 0.9, y: Math.max(-reach.y, Math.min(reach.y, dy)) * 0.9 }
    // a drag with the middle button, which React Flow takes as a pan wherever it starts (on a node too) and which is
    // never a click; it starts on the empty canvas where it can
    const start = await page.evaluate(({ pane, inset, step }) => {
      const rank = (x, y) => {
        const element = document.elementFromPoint(x, y)
        // not on the map or the attribution: the panels of React Flow do not pan
        if (element === null || element.closest(".react-flow") === null || element.closest(".react-flow__panel, .react-flow__minimap") !== null) return undefined
        return element.closest(".react-flow__node") === null ? 0 : 1
      }
      const inside = (x, y) => x >= pane.x + inset && x <= pane.x + pane.width - inset && y >= pane.y + inset && y <= pane.y + pane.height - inset
      const ideal = { x: pane.x + pane.width / 2 - step.x / 2, y: pane.y + pane.height / 2 - step.y / 2 }
      let best, score = Infinity
      for (let x = pane.x + inset; x <= pane.x + pane.width - inset; x += 16) {
        for (let y = pane.y + inset; y <= pane.y + pane.height - inset; y += 16) {
          if (!inside(x + step.x, y + step.y)) continue
          const r = rank(x, y)
          if (r === undefined) continue
          const s = r * 1e6 + Math.hypot(x - ideal.x, y - ideal.y)
          if (s < score) { best = { x, y }; score = s }
        }
      }
      return best ?? ideal
    }, { pane, inset, step })
    await page.mouse.move(start.x, start.y)
    await page.mouse.down({ button: "middle" })
    await page.mouse.move(start.x + step.x, start.y + step.y, { steps: 8 })
    await page.mouse.up({ button: "middle" })
  }
}

/** Opens a folder or a file of the overview: its collapsed folders first, from the top, each brought into the window. */
async function openInOverview(page, path, isFile) {
  const parts = path.split("/")
  const ids = parts.slice(0, -1).map((_, i) => `folder:${parts.slice(0, i + 1).join("/")}`)
  ids.push(isFile ? `file:${path}` : `folder:${path}`)
  for (const id of ids) {
    const element = nodeOf(page, id)
    if ((await element.count()) === 0) continue                    // a folder the tree does not draw
    if (await element.evaluate((el) => el.classList.contains("frame"))) continue
    await dragIntoWindow(page, id)
    await element.dblclick()
    await settled(page, id)
  }
  await page.keyboard.press("Escape")                              // the double click also selected: the picture without shadow
  await settled(page)
}

async function shot(page, name) {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `ui-${project}-${name}.png`) })
}

async function openPage(page, url) {
  await page.goto(url)
  await settled(page)
}

// ---------- one run ----------

/** One run on a fresh server. The first run (`known` undefined) also makes the plan and records the facts and screenshots. */
async function run(page, known) {
  const first = known === undefined
  const server = startServer()
  const result = {}
  try {
    const url = await server.url
    await page.goto(url)
    await page.waitForFunction(() => window.__firstNode !== undefined, null, { timeout: TIMEOUT, polling: 50 })
    result.startToGraph = (await page.evaluate(() => window.__firstNode)) - server.startedAt
    await settled(page)

    if (first) {
      result.plan = plan(await (await fetch(url + "api/graph")).json())
      if (!result.plan) return result
      result.firstView = factsOf(await snapshot(page))
      await shot(page, "1-first-view")
    }
    result.plan ??= known
    const { target, callers } = result.plan

    // full beam: from the click on the search hit to the first frame with the beam's nodes on the canvas
    await page.getByTestId("search").fill(target.name)
    const place = `${target.file}:${target.startLine}`
    const hit = page.getByTestId("search-hit").filter({ has: page.locator(".hit-place").getByText(place, { exact: true }) }).first()
    await hit.waitFor({ timeout: TIMEOUT })
    await page.evaluate((id) => {
      window.__beam = {}
      window.addEventListener("click", () => {
        window.__beam.click = performance.now()
        const look = () => {
          const nodes = [...document.querySelectorAll('[data-testid="node"]')]
          const count = Number((document.querySelector('[data-testid="node-count"]')?.textContent ?? "").replace(/\D+/g, ""))
          if (document.querySelector('[data-testid="crumb-beam"]') && nodes.length === count && nodes.some((el) => el.dataset.id === id)) {
            window.__beam.frame = performance.now()
            return
          }
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }, { capture: true, once: true })
    }, target.id)
    await hit.click()
    await page.waitForFunction(() => window.__beam.frame !== undefined, null, { timeout: TIMEOUT, polling: 50 })
    result.beam = await page.evaluate(() => window.__beam.frame - window.__beam.click)
    await settled(page)
    const beamSnap = await snapshot(page)
    result.beamCanvas = beamSnap.count
    if (first) {
      result.beamFacts = factsOf(beamSnap)
      await shot(page, "4-beam")
    }

    // click to shadow: a direct caller (or callee, see plan) of the target, brought into the window, clicked. The
    // first frame after the shadow or the summary changed: a click whose beam holds the same nodes (a chain) changes
    // no `data-dim`, only the summary, and both change in the same render
    const shown = new Set(beamSnap.nodes.map((n) => n.id))
    const caller = callers.find((id) => shown.has(id))
    result.caller = caller
    if (caller) {
      await dragIntoWindow(page, caller)
      await page.evaluate(() => {
        window.__shadow = {}
        window.addEventListener("click", () => { window.__shadow.click = performance.now() }, { capture: true, once: true })
        const observers = []
        let seen = false
        const changed = () => {
          if (seen) return
          seen = true
          for (const observer of observers) observer.disconnect()
          requestAnimationFrame(() => { window.__shadow.frame = performance.now() })
        }
        observers.push(new MutationObserver(changed), new MutationObserver(changed))
        observers[0].observe(document.querySelector(".react-flow"), { subtree: true, attributes: true, attributeFilter: ["data-dim"] })
        observers[1].observe(document.querySelector('[data-testid="strip"]'), { subtree: true, childList: true, characterData: true, attributes: true })
      })
      await nodeOf(page, caller).click()
      await page.waitForFunction(() => window.__shadow.frame !== undefined, null, { timeout: 10_000, polling: 50 })
      result.click = await page.evaluate(() => window.__shadow.frame - window.__shadow.click)
      result.dimmed = await page.locator('[data-testid="node"][data-dim="true"]').count()
    }

    if (first) {
      // the code panel opened on the target
      await page.keyboard.press("Escape")
      await dragIntoWindow(page, target.id)
      await nodeOf(page, target.id).dblclick()
      await page.getByTestId("code-panel").waitFor({ timeout: TIMEOUT })
      await settled(page)
      await shot(page, "5-panel")

      // the three folders with the most files directly inside, and the three files with the most functions, one at a time
      result.folders = []
      for (const [i, folder] of result.plan.folders.entries()) {
        await openPage(page, url)
        await openInOverview(page, folder.path, false)
        result.folders.push({ ...folder, facts: factsOf(await snapshot(page), `folder:${folder.path}`) })
        await shot(page, i === 0 ? "2-folder" : `2-folder-${i + 1}`)
      }
      result.files = []
      for (const [i, file] of result.plan.files.entries()) {
        await openPage(page, url)
        await openInOverview(page, file.path, true)
        result.files.push({ ...file, facts: factsOf(await snapshot(page), `file:${file.path}`) })
        await shot(page, i === 0 ? "3-file" : `3-file-${i + 1}`)
      }
    }
  } finally {
    await stopServer(server)
  }
  return result
}

// ---------- main ----------

const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: WINDOW, deviceScaleFactor: 1 })
  // the first frame with a canvas node, as wall-clock time, recorded inside the page
  await context.addInitScript(() => {
    const look = () => {
      const el = document.querySelector('[data-testid="node"]')
      if (el && el.getBoundingClientRect().width > 0) {
        window.__firstNode = performance.timeOrigin + performance.now()
        return
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  const results = []
  for (let i = 0; i < runs; i++) {
    const page = await context.newPage()                         // the browser is open before the server starts
    await page.goto("about:blank")
    const result = await run(page, results[0]?.plan)
    results.push(result)
    await page.close()
    if (!result.plan) break
  }

  const { plan: p, firstView, beamFacts, folders, files } = results[0]
  print(`Project: ${project} (${dir})`)
  print(`Window: ${WINDOW.width} x ${WINDOW.height} px`)
  if (!p) {
    print("No function outside test files: nothing to measure.")
    process.exitCode = 2
  } else report(p, firstView, beamFacts, folders, files, results)
} finally {
  await browser.close()
}

function report(p, firstView, beamFacts, folders, files, results) {
  // the nodes of a beam are functions, methods, classes and the top-level code of files; the function itself is not counted
  print(`Largest beam: ${p.target.id} (${p.target.file}:${p.target.startLine}), ${p.beamSize} distinct nodes outside test files, ${p.beamAll} in all`)
  print(`Direct ${p.clickedSide} clicked: ${results[0].caller ?? "none on the canvas"}${p.clickedSide === "callee" ? " (the function has no callers)" : ""}`)
  for (const [i, r] of results.entries()) {
    print(`Run ${i + 1}: start to graph ${round(r.startToGraph)} ms, full beam ${round(r.beam)} ms (${r.beamCanvas} nodes on the canvas), ` +
      `click to shadow ${r.click === undefined ? "-" : `${r.click.toFixed(1)} ms (${r.dimmed} dimmed)`}`)
  }
  const clicks = results.map((r) => r.click).filter((x) => x !== undefined)
  print(`Median: start to graph ${round(median(results.map((r) => r.startToGraph)))} ms, full beam ${round(median(results.map((r) => r.beam)))} ms, ` +
    `click to shadow ${clicks.length ? `${median(clicks).toFixed(1)} ms` : "-"}`)
  const line = (f) => `${f.nodes} nodes (${f.functions} functions), ${f.width} x ${f.height} px at zoom 1, zoom ${f.zoom}, ` +
    `${f.inWindow} wholly and ${f.partlyInWindow} partly in the window, largest row ${f.row}, map ${f.map ? "on" : "off"}`
  const framed = (f) => (f.facts ? line(f.facts) : "SKIP, the canvas does not draw it as a frame")
  print(`First view: ${line(firstView)}`)
  print(`Full beam: ${line(beamFacts)}`)
  for (const f of folders) print(`Folder ${f.path}/ (${f.files} files directly inside): ${framed(f)}`)
  for (const f of files) print(`File ${f.path} (${f.inFile} functions in the file): ${framed(f)}`)
}
