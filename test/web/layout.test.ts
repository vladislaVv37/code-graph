import ELK from "elkjs/lib/elk.bundled.js"
import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import {
  absoluteCorner, boxAround, layoutCanvasWithRoutes, layoutKey, modelToDraw, moveFor, toElkGraph,
  type EngineSlot, type LaidOut, type LayoutEngine,
} from "../../web/src/layout.js"
import { buildCanvas, initialState, reduce, type CanvasEdge, type CanvasModel, type CanvasNode } from "../../web/src/state.js"
import { index, report } from "./helpers.js"

const shop = buildIndex(indexProject("test/fixtures/shop"))
const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const model = (nodes: CanvasNode[], edges: CanvasEdge[] = []): CanvasModel => ({ radius: null, totalNodes: nodes.length, nodes, edges })
/** A collapsed file; its label is the last part of the path. */
const fileNode = (path: string, parent?: string): CanvasNode => ({
  id: `file:${path}`, type: "file", label: path.slice(path.lastIndexOf("/") + 1), ...(parent === undefined ? {} : { parent }),
  expanded: false, functions: 1, entryPoints: 0, isTest: false, dim: false, affected: 0,
})
/** An expanded file and one of its functions. */
const frame = (path: string): CanvasNode => ({ id: `file:${path}`, type: "file", label: path, expanded: true, functions: 1, entryPoints: 0, isTest: false, dim: false, affected: 0 })
const fn = (file: string, name: string): CanvasNode => ({
  id: `${file}#${name}`, type: "function", label: name, parent: `file:${file}`, kind: "function", isTest: false, dynamicCalls: 0, isTarget: false, dim: false,
})
const link = (source: string, target: string): CanvasEdge => ({ id: `${source}->${target}`, source, target, unsure: false, count: 1, dim: false })
/** The links that hold the rows, as `<id> <from> -> <to>`. */
const rowLinks = (m: CanvasModel) => toElkGraph(m).edges!.filter((e) => e.id.startsWith("row:")).map((e) => `${e.id} ${e.sources[0]} -> ${e.targets[0]}`)
/** The laid-out nodes in rows, from the top: nodes whose vertical centres are within 2 px stand in one row. */
const rowsOf = (nodes: { y: number; height: number }[]) => {
  const rows: (typeof nodes)[] = []
  let last = -Infinity
  for (const node of [...nodes].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2))) {
    const centre = node.y + node.height / 2
    if (centre - last > 2) rows.push([])
    rows[rows.length - 1].push(node)
    last = centre
  }
  return rows
}
/** A name of 41 characters: a function of the widest kind, 280 px. */
const long = (name: string) => `${name}_${"x".repeat(38)}`

test("ELK graph options and edges", () => {
  const model = buildCanvas(shop, initialState)
  const elk = toElkGraph(model)
  expect(elk.layoutOptions).toMatchObject({ "elk.algorithm": "layered", "elk.direction": "DOWN", "elk.hierarchyHandling": "INCLUDE_CHILDREN" })
  expect(elk.children).toHaveLength(10)
  expect(elk.edges).toHaveLength(model.edges.length)
})
test("children are nested under their parent", () => {
  const model: CanvasModel = { radius: null, totalNodes: 2, edges: [], nodes: [
    { id: "file:a.js", type: "file", label: "a.js", expanded: true, functions: 1, entryPoints: 0, isTest: false, dim: false, affected: 0 },
    { id: "a.js#f", type: "function", label: "f", parent: "file:a.js", kind: "function", isTest: false, dynamicCalls: 0, isTarget: false, dim: false },
  ] }
  expect(toElkGraph(model).children).toEqual([
    expect.objectContaining({ id: "file:a.js", children: [expect.objectContaining({ id: "a.js#f" })] })])
})
test("the ELK input does not depend on the order of the model", () => {
  const model = buildCanvas(shop, initialState)
  const reversed = { ...model, nodes: [...model.nodes].reverse(), edges: [...model.edges].reverse() }
  expect(toElkGraph(reversed)).toEqual(toElkGraph(model))
})
test("the rows inside a frame are as far apart as outside it", () => {
  const model: CanvasModel = { radius: null, totalNodes: 2, edges: [], nodes: [
    { id: "file:a.js", type: "file", label: "a.js", expanded: true, functions: 1, entryPoints: 0, isTest: false, dim: false, affected: 0 },
    { id: "a.js#f", type: "function", label: "f", parent: "file:a.js", kind: "function", isTest: false, dynamicCalls: 0, isTarget: false, dim: false },
  ] }
  const elk = toElkGraph(model)
  for (const key of ["elk.spacing.nodeNode", "elk.layered.spacing.nodeNodeBetweenLayers", "elk.spacing.edgeNode",
    "elk.spacing.edgeEdge", "elk.layered.spacing.edgeEdgeBetweenLayers"]) {
    expect(elk.layoutOptions![key]).toBeDefined()
    expect(elk.children![0].layoutOptions![key]).toBe(elk.layoutOptions![key])
  }
  expect(elk.layoutOptions!["elk.spacing.edgeEdge"]).toBe("4")                 // link lines run 4 px apart
  expect(elk.layoutOptions!["elk.layered.spacing.edgeEdgeBetweenLayers"]).toBe("4")
})
test("the canvas draws a model only on a layout made for its own structure", () => {
  const all = buildCanvas(shop, initialState)
  const fewer = buildCanvas(shop, { ...initialState, hideTests: true })          // one node less, every id known to the old layout
  const boxes = Object.fromEntries(all.nodes.map((n) => [n.id, { x: 0, y: 0, width: 100, height: 48 }]))
  const laidOut: LaidOut = { key: layoutKey(all), model: all, layout: { boxes, routes: {} } }
  expect(modelToDraw(all, layoutKey(all), null)).toBeNull()                       // nothing is laid out yet
  expect(fewer.nodes).toHaveLength(all.nodes.length - 1)
  expect(modelToDraw(fewer, layoutKey(fewer), laidOut)).toBe(all)                 // its own layout is still on the way
  const dimmed = { ...all, nodes: all.nodes.map((n) => ({ ...n, dim: true })) } as CanvasModel
  expect(layoutKey(dimmed)).toBe(layoutKey(all))
  expect(modelToDraw(dimmed, layoutKey(dimmed), laidOut)).toBe(dimmed)            // dimming alone shows at once
})
test("a selection changes nothing the layout depends on", () => {
  const open = { ...initialState, expandedFiles: ["src/price.js"] }
  expect(toElkGraph(buildCanvas(shop, { ...open, selection: ["src/price.js#priceOf"] }))).toEqual(toElkGraph(buildCanvas(shop, open)))
  expect(toElkGraph(buildCanvas(shop, { ...open, selection: ["src/hub.js#hub.send"], includeUnsure: false }))).toEqual(toElkGraph(buildCanvas(shop, open)))
})
test("a selection inside a beam changes nothing the layout depends on", () => {
  const beam = reduce(initialState, { type: "showBeam", targets: ["src/price.js#priceOf"] })
  const plain = toElkGraph(buildCanvas(shop, { ...beam, selection: [] }))
  expect(toElkGraph(buildCanvas(shop, beam))).toEqual(plain)                                              // the target selected
  expect(toElkGraph(buildCanvas(shop, { ...beam, selection: ["src/items.js#listItems"] }))).toEqual(plain)  // a node of the beam
  expect(toElkGraph(buildCanvas(shop, { ...beam, selection: ["src/hub.js#hub.send"] }))).toEqual(plain)     // a node outside it
})
test("the corner of a node on the canvas, whatever its depth", () => {
  const model: CanvasModel = { radius: null, totalNodes: 3, edges: [], nodes: [
    { id: "folder:a", type: "folder", label: "a", expanded: true, files: 1, dim: false, affected: 0 },
    { id: "file:a/b.js", type: "file", label: "b.js", parent: "folder:a", expanded: true, functions: 1, entryPoints: 0, isTest: false, dim: false, affected: 0 },
    { id: "a/b.js#f", type: "function", label: "f", parent: "file:a/b.js", kind: "function", isTest: false, dynamicCalls: 0, isTarget: false, dim: false },
  ] }
  const boxes = {
    "folder:a": { x: 100, y: 50, width: 300, height: 200 },
    "file:a/b.js": { x: 14, y: 37, width: 200, height: 100 },          // relative to its folder
    "a/b.js#f": { x: 14, y: 37, width: 90, height: 30 },               // relative to its file
  }
  expect(absoluteCorner(model, boxes, "folder:a")).toEqual({ x: 100, y: 50 })
  expect(absoluteCorner(model, boxes, "file:a/b.js")).toEqual({ x: 114, y: 87 })
  expect(absoluteCorner(model, boxes, "a/b.js#f")).toEqual({ x: 128, y: 124 })
  expect(absoluteCorner(model, boxes, "gone")).toBeUndefined()
})
test("the viewport keeps the corner of the node an action came from; every other layout is fitted again", () => {
  const closed = buildCanvas(shop, initialState)
  const open = buildCanvas(shop, { ...initialState, expandedFiles: ["src/price.js"] })
  const made = (model: CanvasModel, x: number): LaidOut => ({
    key: layoutKey(model), model,
    layout: { boxes: Object.fromEntries(model.nodes.map((n, i) => [n.id, { x: x + i, y: 10 * i, width: 100, height: 48 }])), routes: {} },
  })
  const before = made(closed, 0), after = made(open, 1000)
  const fit = { x: 1, y: 2, zoom: 0.8 }
  const corner = (laidOut: LaidOut, id: string) => absoluteCorner(laidOut.model, laidOut.layout.boxes, id)

  expect(moveFor(null, after, "file:src/price.js", fit)).toBeNull()                      // the first layout: the canvas opens at its fit
  expect(moveFor(before, after, "file:src/price.js", fit)).toEqual({
    kind: "keep", before: corner(before, "file:src/price.js"), after: corner(after, "file:src/price.js") })
  expect(moveFor(before, after, undefined, fit)).toEqual({ kind: "fit", viewport: fit })      // not an action on a node
  expect(moveFor(before, after, "src/price.js#priceOf", fit)).toEqual({ kind: "fit", viewport: fit })   // the node was not on the first layout
  expect(moveFor(before, after, "file:gone.js", fit)).toEqual({ kind: "fit", viewport: fit })
})
test("the box around nodes, in canvas coordinates", () => {
  const model: CanvasModel = { radius: null, totalNodes: 4, edges: [], nodes: [
    { id: "file:a.js", type: "file", label: "a.js", expanded: true, functions: 2, entryPoints: 0, isTest: false, dim: false, affected: 0 },
    { id: "a.js#f", type: "function", label: "f", parent: "file:a.js", kind: "function", isTest: false, dynamicCalls: 0, isTarget: true, dim: false },
    { id: "a.js#g", type: "function", label: "g", parent: "file:a.js", kind: "function", isTest: false, dynamicCalls: 0, isTarget: true, dim: false },
    { id: "entry:script:a.js", type: "entry", label: "a.js", kind: "script", dim: false },
  ] }
  const boxes = {
    "file:a.js": { x: 100, y: 200, width: 400, height: 300 },
    "a.js#f": { x: 14, y: 37, width: 90, height: 30 },                 // relative to the file: 114..204 by 237..267
    "a.js#g": { x: 200, y: 137, width: 120, height: 30 },              // 300..420 by 337..367
    "entry:script:a.js": { x: 0, y: 0, width: 150, height: 28 },
  }
  expect(boxAround(model, boxes, ["a.js#f"])).toEqual({ x: 114, y: 237, width: 90, height: 30 })
  expect(boxAround(model, boxes, ["a.js#f", "a.js#g"])).toEqual({ x: 114, y: 237, width: 306, height: 130 })
  expect(boxAround(model, boxes, ["a.js#g", "gone"])).toEqual({ x: 300, y: 337, width: 120, height: 30 })     // a node the layout does not have is left out
  expect(boxAround(model, boxes, ["entry:script:a.js", "a.js#g"])).toEqual({ x: 0, y: 0, width: 420, height: 367 })
  expect(boxAround(model, boxes, ["gone"])).toBeUndefined()
  expect(boxAround(model, boxes, [])).toBeUndefined()
})
test("the entry points and the 'more above' node are held in the first row, the 'more below' node in the last", () => {
  const model: CanvasModel = { radius: null, totalNodes: 6, edges: [], nodes: [
    { id: "entry:script:a.js", type: "entry", label: "a.js", kind: "script", dim: false },
    { id: "more:up", type: "more", label: "3 more above", direction: "up", count: 3 },
    { id: "more:down", type: "more", label: "2 more below", direction: "down", count: 2 },
    { id: "file:a.js", type: "file", label: "a.js", expanded: true, functions: 1, entryPoints: 0, isTest: false, dim: false, affected: 0 },
    { id: "a.js#f", type: "function", label: "f", parent: "file:a.js", kind: "function", isTest: false, dynamicCalls: 0, isTarget: false, dim: false },
    { id: "more:file:a.js", type: "more", label: "1 more function", parent: "file:a.js", direction: "file", count: 1 },
  ] }
  const constraint = (id: string) => {
    const find = (nodes: { id: string; layoutOptions?: Record<string, string>; children?: any[] }[]): string | undefined => {
      for (const node of nodes) {
        if (node.id === id) return node.layoutOptions?.["elk.layered.layering.layerConstraint"]
        const inside = find(node.children ?? [])
        if (inside !== undefined) return inside
      }
      return undefined
    }
    return find(toElkGraph(model).children!)
  }
  expect(constraint("entry:script:a.js")).toBe("FIRST_SEPARATE")
  expect(constraint("more:up")).toBe("FIRST_SEPARATE")
  expect(constraint("more:down")).toBe("LAST_SEPARATE")
  expect(constraint("file:a.js")).toBeUndefined()
  expect(constraint("a.js#f")).toBeUndefined()
  expect(constraint("more:file:a.js")).toBeUndefined()
})
test("a frame is as wide as its title, however narrow its content, and no taller than its content", async () => {
  const label = "bin/reports/daily-report.js"                                  // 27 characters: a title of 238 px
  const model: CanvasModel = { radius: null, totalNodes: 2, edges: [], nodes: [
    { id: `file:${label}`, type: "file", label, expanded: true, functions: 1, entryPoints: 0, isTest: false, dim: false, affected: 0 },
    { id: `${label}#<module>`, type: "function", label: "<module>", parent: `file:${label}`, kind: "module", isTest: false, dynamicCalls: 0, isTarget: false, dim: false },
  ] }
  const frame = (await new (ELK as any)().layout(toElkGraph(model))).children[0]
  expect(frame.width).toBeGreaterThanOrEqual(238)                                // the content alone would make it 124
  expect(frame.height).toBeLessThan(100)                                         // 37 for the title row, 30 for the function, 14 below it
})

test("files that nothing links stand in rows no wider than 1600 px, in a folder as on the top level", async () => {
  // a hundred files of 97 px: twelve of them and the 28 px between them make 1472 px, a thirteenth would pass 1600
  const lib = model([
    { id: "folder:lib", type: "folder", label: "lib", expanded: true, files: 100, dim: false, affected: 0 },
    ...range(100).map((i) => fileNode(`lib/l${i}.js`, "folder:lib")),
  ])
  expect(rowLinks(lib)).toHaveLength(88)                                       // every file below the first row hangs under one above
  const folder = (await new (ELK as any)().layout(toElkGraph(lib))).children[0]
  expect(rowsOf(folder.children).map((row) => row.length)).toEqual([12, 12, 12, 12, 12, 12, 12, 12, 4])
  expect(folder.width).toBeLessThanOrEqual(1600 + 28)                          // the rows and the frame's padding of 14 px on both sides

  const top = await new (ELK as any)().layout(toElkGraph(model(range(100).map((i) => fileNode(`l${i}.js`)))))
  expect(rowsOf(top.children).map((row) => row.length)).toEqual([12, 12, 12, 12, 12, 12, 12, 12, 4])
  expect(top.width).toBeLessThanOrEqual(1600)
})

test("linked nodes are one part: it hangs by its first node under the last node of the part above", async () => {
  const [a1, a2, b1, b2, c1, c2, d] = ["a1", "a2", "b1", "b2", "c1", "c2", "d"].map((name) => `a.js#${long(name)}`)
  const names = ["a1", "a2", "b1", "b2", "c1", "c2", "d"].map(long)
  const m = model([frame("a.js"), ...names.map((name) => fn("a.js", name))], [link(a1, a2), link(b1, b2), link(c1, c2)])
  // a pair counts 280 x 2 + 28 = 588 px and the lone function 308: two pairs fill a row (1176), the third would make 1764
  expect(rowLinks(m)).toEqual([
    `row:file:a.js:1:0 ${a2} -> ${c1}`,                                        // the pair c under the pair a
    `row:file:a.js:1:1 ${b2} -> ${d}`,                                         // d under the pair b
  ])
  const reversed = { ...m, nodes: [...m.nodes].reverse(), edges: [...m.edges].reverse() }
  expect(toElkGraph(reversed)).toEqual(toElkGraph(m))                          // whatever the order of the model
  const laid = (await new (ELK as any)().layout(toElkGraph(m))).children[0].children as { id: string; y: number }[]
  const y = (id: string) => laid.find((node) => node.id === id)!.y
  expect(y(c1)).toBeGreaterThan(y(a2))
  expect(y(d)).toBeGreaterThan(y(b2))
})

test("nodes that all call each other: the part hangs by its first node and holds the next row by its last", () => {
  const names = ["a1", "a2", "b1", "b2", "c1", "c2"].map(long)
  const [a1, a2, b1, b2, c1, c2] = names.map((name) => `a.js#${name}`)
  const m = model([frame("a.js"), ...names.map((name) => fn("a.js", name))],
    [link(a1, a2), link(a2, a1), link(b1, b2), link(b2, b1), link(c1, c2), link(c2, c1)])
  expect(rowLinks(m)).toEqual([`row:file:a.js:1:0 ${a2} -> ${c1}`])
})

test("a row with more parts than the row above hangs its last parts under the last part above", () => {
  const wide = range(5).map((i) => long(`a${i}`))
  const m = model([frame("a.js"), ...wide.map((name) => fn("a.js", name)), ...range(8).map((i) => fn("a.js", `z${i}`))])
  // five functions of 280 px and their spacing make 1540 px; the eight of 96 px go to the next row
  expect(rowLinks(m)).toEqual([
    ...range(5).map((i) => `row:file:a.js:1:${i} a.js#${wide[i]} -> a.js#z${i}`),
    ...[5, 6, 7].map((i) => `row:file:a.js:1:${i} a.js#${wide[4]} -> a.js#z${i}`),
  ])
})

/**
 * A fake layout engine for layoutCanvasWithRoutes: every layout waits until the test settles it; `fail` breaks the
 * engine (the worker's own failure). A terminated engine never answers again, like a worker that was ended.
 */
function fakeEngine() {
  const waiting: { resolve(result: unknown): void; reject(error: Error): void }[] = []
  let terminated = false
  let fail: (error: Error) => void = () => {}
  const broken = new Promise<never>((_, reject) => { fail = reject })
  broken.catch(() => {})
  const engine: LayoutEngine = {
    elk: {
      layout: () => new Promise((resolve, reject) => waiting.push({
        resolve: (result) => { if (!terminated) resolve(result as never) },
        reject: (error) => { if (!terminated) reject(error) },
      })),
      terminateWorker: () => { terminated = true },
    } as unknown as LayoutEngine["elk"],
    broken,
  }
  return { engine, waiting, fail: (error: Error) => fail(error), terminated: () => terminated }
}
const engines = () => {
  const made: ReturnType<typeof fakeEngine>[] = []
  const slot: EngineSlot = { start: () => { const fake = fakeEngine(); made.push(fake); return fake.engine } }
  return { made, slot }
}
/** The promise, or a rejection when it has not settled within a second. */
const within = <T>(promise: Promise<T>) => Promise.race([promise,
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error("never settled")), 1000))])
const empty = model([])
const elkResult = { id: "root", children: [], edges: [] }

test("a layout that ELK rejects leaves the engine and the other layouts alone", async () => {
  const { made, slot } = engines()
  const first = layoutCanvasWithRoutes(empty, slot), second = layoutCanvasWithRoutes(empty, slot)
  expect(made).toHaveLength(1)
  expect(made[0].waiting).toHaveLength(2)
  made[0].waiting[0].reject(new Error("ELK could not lay out this graph"))
  await expect(within(first)).rejects.toThrow("ELK could not lay out this graph")
  made[0].waiting[1].resolve(elkResult)
  await expect(within(second)).resolves.toEqual({ boxes: {}, routes: {} })
  expect(made[0].terminated()).toBe(false)
  const third = layoutCanvasWithRoutes(empty, slot)
  expect(made).toHaveLength(1)                                                 // still the same engine
  made[0].waiting[2].resolve(elkResult)
  await expect(within(third)).resolves.toEqual({ boxes: {}, routes: {} })
})

test("an engine that breaks rejects every layout waiting on it, and the next layout starts a new one", async () => {
  const { made, slot } = engines()
  const first = layoutCanvasWithRoutes(empty, slot), second = layoutCanvasWithRoutes(empty, slot)
  made[0].fail(new Error("The layout worker failed"))
  await expect(within(first)).rejects.toThrow("The layout worker failed")
  await expect(within(second)).rejects.toThrow("The layout worker failed")
  expect(made[0].terminated()).toBe(true)
  const next = layoutCanvasWithRoutes(empty, slot)
  expect(made).toHaveLength(2)
  made[1].waiting[0].resolve(elkResult)
  await expect(within(next)).resolves.toEqual({ boxes: {}, routes: {} })
})

test("a node with a link out of its frame stays where ELK puts it; the top level of a beam is left alone", () => {
  const names = range(20).map((i) => `f${i}`)
  const nodes = [frame("a.js"), ...names.map((name) => fn("a.js", name)), fileNode("b.js")]
  // twenty functions of 96 px: twelve in a row (1488 px with the spacing), eight below
  expect(rowLinks(model(nodes))).toHaveLength(8)
  // each of them calls b.js: every one has a link that leaves the frame
  expect(rowLinks(model(nodes, names.map((name) => link(`a.js#${name}`, "file:b.js"))))).toEqual([])
  // twenty files next to a "more above" node: the container has a node held in its row
  const files = range(20).map((i) => fileNode(`l${i}.js`))
  expect(rowLinks(model(files))).toHaveLength(8)
  expect(rowLinks(model([{ id: "more:up", type: "more", label: "3 more above", direction: "up", count: 3 }, ...files]))).toEqual([])
})

test("marks move nothing: the layout key of the overview and of a beam is the same with and without a report", () => {
  for (const state of [initialState, { ...initialState, expandedFiles: ["a.js"] }, reduce(initialState, { type: "showBeam", targets: ["b.js#h"] })]) {
    expect(layoutKey(buildCanvas(index, state, 40, report))).toBe(layoutKey(buildCanvas(index, state)))
  }
})

test("a cycle overlay leaves the invisible links between the rows alone", () => {
  const nodes = range(26).map(i => fileNode(`f${i}.js`))
  expect(layoutKey(model(nodes, [{ ...link("file:f0.js", "file:f1.js"), overlay: true, mark: "alert" }]))).toEqual(layoutKey(model(nodes)))
})
