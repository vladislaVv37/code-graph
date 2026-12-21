import { expect, test } from "vitest"
import { pairNodes } from "../../src/core/changes/pair.js"
import { buildIndex, type GraphIndex } from "../../src/core/graph/index.js"
import { search } from "../../src/core/graph/search.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { Graph } from "../../src/core/model.js"
import {
  beamFits, buildCanvas, carryOver, clickAction, doubleClickAction, FIRST_VIEW_NODES, fileStandIn, folderNodeId, hitActions, initialFolders,
  initialState, nodesInFolder, reduce, selectionLabel, standIn, type CanvasModel, type CanvasState,
} from "../../web/src/state.js"
import { makeGraph, makeReport, type GraphSpec } from "../core/helpers/graph.js"
import { g, handlers, index, link, report, swap } from "./helpers.js"

const shop = buildIndex(indexProject("test/fixtures/shop"))
const byId = (m: CanvasModel, id: string) => m.nodes.find((n) => n.id === id) as any
const edgeIds = (m: CanvasModel) => m.edges.map((e) => `${e.source} -> ${e.target}`)
const edgeOf = (m: CanvasModel, id: string) => m.edges.find((e) => e.id === id)
const PRICE = "src/price.js#priceOf"

const range = (n: number) => Array.from({ length: n }, (_, i) => i)
// one file big.js with the functions f0 … f199
const bigFileNodes = range(200).map((i) => `big.js#f${i}`)
// two files x.js and y.js with 30 functions each
const twoFilesNodes = ["x.js", "y.js"].flatMap((file) => range(30).map((i) => `${file}#f${i}`))
// 200 files a/f0.js … d/f49.js, one function each; a link from every a/f(i).js to b/f(i).js
const bigNodes = ["a", "b", "c", "d"].flatMap((dir) => range(50).map((i) => `${dir}/f${i}.js#f`))
const bigEdges: GraphSpec["edges"] = range(50).map((i) => [`a/f${i}.js#f`, `b/f${i}.js#f`])
const big = buildIndex(makeGraph({ nodes: bigNodes, edges: bigEdges }))
// 200 files src/a/f0.js … src/a/f99.js and src/b/f0.js … src/b/f99.js, one function each
const nestedNodes = ["src/a", "src/b"].flatMap((dir) => range(100).map((i) => `${dir}/f${i}.js#f`))
// 179 files, one function each: index.js, lib/l0.js … l99.js, src/main.js, src/api/a0.js … a4.js,
// src/core/c0.js … c39.js, src/ui/u0.js … u29.js, tools/t0.js, tools/t1.js
const mixedNodes = [
  "index.js#f", ...range(100).map((i) => `lib/l${i}.js#f`), "src/main.js#f", ...range(5).map((i) => `src/api/a${i}.js#f`),
  ...range(40).map((i) => `src/core/c${i}.js#f`), ...range(30).map((i) => `src/ui/u${i}.js#f`), "tools/t0.js#f", "tools/t1.js#f",
]
// one file c.js with the chain n0 → n1 → … → n399
const chainNodes = range(400).map((i) => `c.js#n${i}`)
const chainEdges: GraphSpec["edges"] = range(399).map((i) => [`c.js#n${i}`, `c.js#n${i + 1}`])

test("reduce", () => {
  let s = reduce(initialState, { type: "toggleFile", path: "a.js" })
  expect(s.expandedFiles).toEqual(["a.js"])
  expect(reduce(s, { type: "toggleFile", path: "a.js" }).expandedFiles).toEqual([])
  s = reduce(s, { type: "select", ids: ["a.js#f"] })
  expect(reduce(s, { type: "clear" }).selection).toEqual([])
  s = reduce(s, { type: "showBeam", targets: ["a.js#f"] })
  expect(s).toMatchObject({ view: "beam", beamTargets: ["a.js#f"], selection: ["a.js#f"], extraUp: 0, extraDown: 0 })
  expect(reduce(s, { type: "more", direction: "up" }).extraUp).toBe(1)
  expect(reduce(s, { type: "overview" })).toMatchObject({ view: "overview", selection: [], expandedFiles: ["a.js"] })
  expect(reduce(s, { type: "collapseAll" })).toMatchObject({ expandedFiles: [], expandedFolders: [], extraUp: 0, extraDown: 0 })
})

test("overview of a small project: one node per file", () => {
  const m = buildCanvas(shop, initialState)
  expect(m.nodes.every((n) => n.type === "file")).toBe(true)
  expect(m.nodes).toHaveLength(10)
  expect(m.totalNodes).toBe(10)
  expect(m.radius).toBeNull()
  expect(m.nodes.some((n: any) => n.dim)).toBe(false)
  expect(byId(m, "file:server.js")).toMatchObject({ label: "server.js", expanded: false, entryPoints: 3 })
  expect(byId(m, "file:src/price.js")).toMatchObject({ functions: 2, entryPoints: 0 })
  expect(edgeIds(m)).toContain("file:src/items.js -> file:src/price.js")
  expect(m.edges.find((e) => e.source === "file:src/legacy.js" && e.target === "file:src/hub.js")).toMatchObject({ unsure: true, count: 1 })
})

test("hidden tests", () =>
  expect(buildCanvas(shop, { ...initialState, hideTests: true }).nodes.map((n) => n.id)).not.toContain("file:test/price.test.js"))

test("over budget: folders are collapsed and expand one level", () => {
  const m = buildCanvas(big, initialState)
  expect(m.nodes.map((n) => n.id)).toEqual(["folder:a", "folder:b", "folder:c", "folder:d"])
  expect(byId(m, "folder:a")).toMatchObject({ files: 50 })
  expect(m.edges).toEqual([expect.objectContaining({ source: "folder:a", target: "folder:b", count: 50 })])
  const open = buildCanvas(big, { ...initialState, expandedFolders: ["a"] })
  expect(open.nodes.filter((n) => n.type === "file")).toHaveLength(50)
  expect(byId(open, "file:a/f0.js").parent).toBe("folder:a")
  expect(open.totalNodes).toBe(54)
})

test("the overview opens folder levels while the canvas stays within the budget", () => {
  expect(initialFolders(shop)).toEqual([])                       // 10 files: no folders at all
  expect(initialFolders(big)).toEqual([])                        // opening a, b, c, d would give 204 nodes
  // 200 files: src/a/f0.js … src/a/f99.js and src/b/f0.js … src/b/f99.js, one function each, no edges
  const nested = buildIndex(makeGraph({ nodes: nestedNodes, edges: [] }))
  expect(buildCanvas(nested, initialState).nodes.map((n) => n.id)).toEqual(["folder:src"])
  expect(initialFolders(nested)).toEqual(["src"])                // src, src/a, src/b: 3 nodes; one more level gives 203
  const open = buildCanvas(nested, { ...initialState, expandedFolders: ["src"] })
  expect(open.nodes.map((n) => n.id)).toEqual(["folder:src", "folder:src/a", "folder:src/b"])
  expect(open.nodes[1]).toMatchObject({ label: "a", parent: "folder:src", files: 100, expanded: false })
})

test("the overview breaks down the biggest folders first and stays small", () => {
  // 179 files, one function each, no edges: index.js, lib/l0.js … l99.js, src/main.js, src/api/a0.js … a4.js,
  // src/core/c0.js … c39.js, src/ui/u0.js … u29.js, tools/t0.js, tools/t1.js
  const mixed = buildIndex(makeGraph({ nodes: mixedNodes, edges: [] }))
  expect(initialFolders(mixed)).toEqual(["src", "src/api", "tools"])
  expect(initialFolders(mixed, 10)).toEqual(["src", "tools"])     // src adds 4 (8 nodes), api would make 13, tools makes 10
  const open = buildCanvas(mixed, { ...initialState, expandedFolders: initialFolders(mixed) })
  expect(open.nodes).toHaveLength(15)             // index.js, lib, src, tools; api, core, ui, main.js; five files; two files
  expect(open.nodes.length).toBeLessThanOrEqual(FIRST_VIEW_NODES)
})

test("selection dims everything outside the beam; collapsed files stand in for their functions", () => {
  const m = buildCanvas(shop, { ...initialState, selection: [PRICE] })
  expect(m.radius!.summary).toMatchObject({ entryPoints: 3, functions: 4, tests: 1, uses: 2 })
  const dim = m.nodes.filter((n: any) => n.dim).map((n) => n.id)
  expect(dim).toEqual(["file:src/hub.js", "file:src/legacy.js", "file:src/store.js"])
  expect(byId(m, "file:src/price.js").affected).toBe(2)          // priceOf and base
  expect(byId(m, "file:src/items.js").affected).toBe(1)
  expect(m.edges.find((e) => e.source === "file:src/items.js" && e.target === "file:src/store.js")!.dim).toBe(true)
  expect(m.edges.find((e) => e.source === "file:src/items.js" && e.target === "file:src/price.js")!.dim).toBe(false)
})

test("expanded file shows its functions and re-targets edges", () => {
  const m = buildCanvas(shop, { ...initialState, expandedFiles: ["src/price.js"], selection: [PRICE] })
  expect(m.nodes.filter((n) => n.type === "function").map((n) => n.id)).toEqual([PRICE, "src/price.js#base"])
  expect(byId(m, PRICE)).toMatchObject({ parent: "file:src/price.js", isTarget: true, dim: false })
  expect(byId(m, "file:src/price.js").expanded).toBe(true)
  expect(edgeIds(m)).toEqual(expect.arrayContaining([
    `file:src/items.js -> ${PRICE}`, `${PRICE} -> src/price.js#base`, `${PRICE} -> file:src/util.js`]))
})

test("selecting a whole file", () => {
  const ids = shop.nodesByFile.get("src/price.js")!.map((n) => n.id)
  expect(buildCanvas(shop, { ...initialState, selection: ids }).radius!.summary).toMatchObject({ entryPoints: 3, functions: 4 })
})

test("sure links only", () => {
  const m = buildCanvas(shop, { ...initialState, selection: ["src/hub.js#hub.send"], includeUnsure: false })
  expect(m.radius!.summary.functions).toBe(0)
  expect(byId(m, "file:src/legacy.js").dim).toBe(true)
})

test("a file with more functions than the budget is cut; the beam goes first", () => {
  // one file big.js with the functions f0 … f199, a link f199 → f0
  const big = buildIndex(makeGraph({ nodes: bigFileNodes, edges: [["big.js#f199", "big.js#f0"]] }))
  const m = buildCanvas(big, { ...initialState, expandedFiles: ["big.js"], selection: ["big.js#f0"] })
  const fns = m.nodes.filter((n) => n.type === "function").map((n) => n.id)
  expect(fns).toHaveLength(40)
  expect(fns.slice(0, 2)).toEqual(["big.js#f0", "big.js#f199"])
  expect(byId(m, "more:file:big.js")).toMatchObject({ direction: "file", count: 160, parent: "file:big.js" })
})

test("what the user expanded goes on top of the budget", () => {
  // two files x.js and y.js with 30 functions each: either is within the budget, the two together are over it
  const two = buildIndex(makeGraph({ nodes: twoFilesNodes, edges: [] }))
  const m = buildCanvas(two, { ...initialState, expandedFiles: ["x.js", "y.js"] })
  expect(m.nodes.filter((n) => n.type === "function")).toHaveLength(60)
  expect(m.totalNodes).toBe(62)
})

test("the name of a selection", () => {
  expect(selectionLabel(shop, [PRICE])).toBe("priceOf")
  expect(selectionLabel(shop, shop.nodesByFile.get("src/price.js")!.map((n) => n.id))).toBe("src/price.js")
  expect(selectionLabel(shop, [PRICE, "src/cart.js#total"])).toBe("priceOf +1")
  expect(selectionLabel(shop, nodesInFolder(shop, "src"))).toBe("src/")
})

test("a folder stands for every node of every file inside it", () => {
  const inSrc = [...shop.nodesByFile].filter(([path]) => path.startsWith("src/")).flatMap(([, nodes]) => nodes.map((n) => n.id))
  expect([...nodesInFolder(shop, "src")].sort()).toEqual([...inSrc].sort())
  expect(nodesInFolder(shop, "src")).toContain(PRICE)
  expect(nodesInFolder(shop, "bin")).toEqual(shop.nodesByFile.get("bin/report.js")!.map((n) => n.id))
  expect(nodesInFolder(shop, "sr")).toEqual([])                  // a folder, not a prefix of a name
  const radius = buildCanvas(shop, { ...initialState, selection: nodesInFolder(shop, "src") }).radius!
  expect(radius.targets).toHaveLength(nodesInFolder(shop, "src").length)
})

// A project where one file holds the target, a caller of it and a function with more links than either
const order = buildIndex(makeGraph({
  nodes: ["a.js#t", "a.js#u", "a.js#w", "b.js#x", "b.js#y", "b.js#z"],
  edges: [["a.js#u", "a.js#t"], ["a.js#w", "b.js#x"], ["a.js#w", "b.js#y"], ["a.js#w", "b.js#z"]],
}))
const functionsOf = (m: CanvasModel) => m.nodes.filter((n) => n.type === "function").map((n) => n.id)

test("functions of an expanded file: the targets, the rest of the beam, then the most linked", () => {
  const open = { ...initialState, expandedFiles: ["a.js"] }
  expect(functionsOf(buildCanvas(order, open))).toEqual(["a.js#w", "a.js#t", "a.js#u"])           // 3 links, then 1 and 1 by line
  expect(functionsOf(buildCanvas(order, { ...open, selection: ["a.js#t"] }))).toEqual(["a.js#t", "a.js#u", "a.js#w"])
  expect(functionsOf(buildCanvas(order, { ...open, selection: ["a.js#u"] }))).toEqual(["a.js#u", "a.js#t", "a.js#w"])
})

test("a <module> node is shown only when it has a link", () => {
  const m = buildCanvas(shop, { ...initialState, expandedFiles: ["bin/report.js", "src/store.js"] })
  expect(functionsOf(m)).toEqual(expect.arrayContaining(["bin/report.js#<module>"]))           // it calls total and priceOf
  expect(functionsOf(m)).not.toContain("src/store.js#<module>")                                 // it has no links
  expect(byId(m, "bin/report.js#<module>")).toMatchObject({ label: "<module>", kind: "module", parent: "file:bin/report.js" })
})

test("a function that is not on the canvas is drawn as its file; a frame has no link to its own function", () => {
  // a has 3 links, b and c have 2 each, e has none: with room for two functions c and e are cut
  const cut = buildIndex(makeGraph({
    nodes: ["x.js#a", "x.js#b", "x.js#c", "x.js#e", "y.js#caller"],
    edges: [["x.js#a", "x.js#b"], ["x.js#b", "x.js#a"], ["x.js#c", "x.js#a"], ["y.js#caller", "x.js#c"]],
  }))
  const m = buildCanvas(cut, { ...initialState, expandedFiles: ["x.js"] }, 2)
  expect(functionsOf(m)).toEqual(["x.js#a", "x.js#b"])
  expect(byId(m, "more:file:x.js")).toMatchObject({ count: 2, label: "2 more functions" })
  // caller -> c ends at the frame of x.js; c -> a would join the frame to its own function and is left out
  expect(edgeIds(m)).toEqual(["file:y.js -> file:x.js", "x.js#a -> x.js#b", "x.js#b -> x.js#a"])
})

test("links between the functions of two expanded files, and from an expanded file to a collapsed file", () => {
  const m = buildCanvas(shop, { ...initialState, expandedFiles: ["src/items.js", "src/price.js"] })
  expect(edgeIds(m)).toEqual(expect.arrayContaining([
    "src/items.js#listItems -> src/price.js#priceOf", "src/items.js#listItems -> file:src/store.js",
    "src/items.js#addItem -> file:src/store.js", "file:server.js -> src/items.js#listItems",
  ]))
  const merged = m.edges.filter((e) => e.target === "file:src/store.js")
  expect(merged.map((e) => e.source)).toEqual(["src/items.js#addItem", "src/items.js#listItems"])
  expect(edgeIds(m).filter((e) => e.startsWith("file:src/items.js"))).toEqual([])                // the frame itself has no links
})

test("a link from a function of an expanded file to a collapsed folder ends at the folder", () => {
  const m = buildCanvas(big, { ...initialState, expandedFolders: ["a"], expandedFiles: ["a/f0.js"] })
  expect(edgeIds(m)).toContain("a/f0.js#f -> folder:b")
  expect(edgeIds(m)).toContain("file:a/f1.js -> folder:b")                  // a collapsed file next to it, as before
  expect(edgeIds(m).filter((e) => e.startsWith("file:a/f0.js"))).toEqual([])
})

test("with the tests hidden an expanded file has no link to a test file", () => {
  const open = { ...initialState, expandedFiles: ["src/price.js"] }
  const callers = (m: CanvasModel) => m.edges.filter((e) => e.target === PRICE).map((e) => e.source)
  expect(callers(buildCanvas(shop, open))).toEqual(["file:bin/report.js", "file:src/cart.js", "file:src/items.js", "file:test/price.test.js"])
  expect(callers(buildCanvas(shop, { ...open, hideTests: true }))).toEqual(["file:bin/report.js", "file:src/cart.js", "file:src/items.js"])
})

test("an unsure link of an expanded file stays unsure, to a file and to a function", () => {
  const toFile = buildCanvas(shop, { ...initialState, expandedFiles: ["src/legacy.js"] })
  expect(edgeOf(toFile, "src/legacy.js#notify->file:src/hub.js")).toMatchObject({ unsure: true, count: 1 })
  const toFunction = buildCanvas(shop, { ...initialState, expandedFiles: ["src/legacy.js", "src/hub.js"] })
  expect(edgeOf(toFunction, "src/legacy.js#notify->src/hub.js#hub.send")).toMatchObject({ unsure: true, count: 1 })
})

test("links of collapsed files are merged as before, with the count of every link", () => {
  const m = buildCanvas(shop, { ...initialState, expandedFiles: ["src/price.js"] })
  expect(m.edges.find((e) => e.id === "file:src/items.js->file:src/store.js")).toMatchObject({ count: 2, unsure: false })
  expect(m.edges.find((e) => e.id === "file:src/legacy.js->file:src/hub.js")).toMatchObject({ count: 1, unsure: true })
  expect(m.edges.find((e) => e.id === `${PRICE}->file:src/util.js`)).toMatchObject({ count: 1, unsure: false })
  // the links of an expanded file are drawn from its functions, not from the file
  expect(edgeIds(m)).not.toContain("file:src/items.js -> file:src/price.js")
  expect(m.edges.filter((e) => e.target === PRICE).map((e) => e.source)).toEqual(
    ["file:bin/report.js", "file:src/cart.js", "file:src/items.js", "file:test/price.test.js"])
})

test("an expanded file inside an expanded folder; folders count the beam of every file inside", () => {
  const m = buildCanvas(big, { ...initialState, expandedFolders: ["a"], expandedFiles: ["a/f0.js"], selection: ["a/f0.js#f"] })
  expect(byId(m, "a/f0.js#f").parent).toBe("file:a/f0.js")
  expect(byId(m, "file:a/f0.js")).toMatchObject({ parent: "folder:a", expanded: true, affected: 1, dim: false })
  expect(byId(m, "file:a/f1.js")).toMatchObject({ affected: 0, dim: true })
  expect(byId(m, "folder:a")).toMatchObject({ affected: 1, dim: false })
  expect(byId(m, "folder:b")).toMatchObject({ affected: 1, dim: false })                       // f0.js of b is downstream
  expect(byId(m, "folder:c")).toMatchObject({ affected: 0, dim: true })
  expect(byId(m, "folder:d")).toMatchObject({ affected: 0, dim: true })
})

test("more nodes are never dimmed; inside a lit file a function outside the beam is dimmed", () => {
  const cut = buildIndex(makeGraph({ nodes: ["x.js#a", "x.js#b", "x.js#c", "x.js#e", "y.js#d"], edges: [] }))
  const m = buildCanvas(cut, { ...initialState, expandedFiles: ["x.js"], selection: ["x.js#a"] }, 2)
  expect(byId(m, "more:file:x.js")).not.toHaveProperty("dim")
  expect(byId(m, "x.js#a")).toMatchObject({ dim: false, isTarget: true })
  expect(byId(m, "x.js#b")).toMatchObject({ dim: true, isTarget: false })
  expect(byId(m, "file:x.js")).toMatchObject({ dim: false, affected: 1 })
  expect(byId(m, "file:y.js")).toMatchObject({ dim: true, affected: 0 })
})

test("hidden tests stay out of the canvas but not out of the summary", () => {
  const m = buildCanvas(shop, { ...initialState, hideTests: true, selection: [PRICE] })
  expect(m.radius!.summary.tests).toBe(1)
  expect(m.nodes.map((n) => n.id)).not.toContain("file:test/price.test.js")
  expect(m.edges.some((e) => e.source === "file:test/price.test.js")).toBe(false)
})

test("a selection that names a node the graph does not have is ignored", () => {
  expect(buildCanvas(shop, { ...initialState, selection: ["gone.js#f"] }).radius).toBeNull()
  expect(buildCanvas(shop, { ...initialState, selection: ["gone.js#f", PRICE] }).radius!.targets).toEqual([PRICE])
})

test("clearing an empty selection changes nothing", () => {
  expect(reduce(initialState, { type: "clear" })).toBe(initialState)
})

test("a click selects what the node stands for; a double click opens or closes it", () => {
  const m = buildCanvas(shop, { ...initialState, expandedFiles: ["src/price.js"] })
  const ids = (path: string) => shop.nodesByFile.get(path)!.map((n) => n.id)
  expect(clickAction(shop, byId(m, PRICE))).toEqual({ type: "select", ids: [PRICE] })
  expect(clickAction(shop, byId(m, "file:src/price.js"))).toEqual({ type: "select", ids: ids("src/price.js") })     // the frame
  expect(clickAction(shop, byId(m, "file:src/items.js"))).toEqual({ type: "select", ids: ids("src/items.js") })
  expect(ids("src/price.js")).toContain("src/price.js#<module>")
  expect(doubleClickAction(byId(m, "file:src/price.js"))).toEqual({ type: "toggleFile", path: "src/price.js" })
  expect(doubleClickAction(byId(m, PRICE))).toBeNull()

  const folders = buildCanvas(big, { ...initialState, expandedFolders: ["a"] })
  expect(clickAction(big, byId(folders, "folder:b"))).toEqual({ type: "select", ids: nodesInFolder(big, "b") })
  expect(clickAction(big, byId(folders, "folder:a"))).toEqual({ type: "select", ids: nodesInFolder(big, "a") })    // the frame
  expect(nodesInFolder(big, "b")).toHaveLength(50)
  expect(doubleClickAction(byId(folders, "folder:a"))).toEqual({ type: "toggleFolder", path: "a" })

  const cut = buildCanvas(buildIndex(makeGraph({ nodes: bigFileNodes, edges: [] })), { ...initialState, expandedFiles: ["big.js"] })
  expect(clickAction(shop, byId(cut, "more:file:big.js"))).toBeNull()
  expect(doubleClickAction(byId(cut, "more:file:big.js"))).toBeNull()
})

test("the name of a selection: a file with only a module, nodes of several files, a folder that is not the whole", () => {
  expect(selectionLabel(shop, ["server.js#<module>"])).toBe("server.js")                       // the module stands for its file
  expect(selectionLabel(shop, ["src/price.js#<module>"])).toBe("<module>")                     // the file has other nodes
  expect(selectionLabel(shop, [...nodesInFolder(shop, "src"), "bin/report.js#<module>"])).toMatch(/ \+\d+$/)
  expect(selectionLabel(shop, shop.nodesByFile.get("src/price.js")!.slice(1).map((n) => n.id))).toBe("priceOf +1")   // not the whole file
  expect(selectionLabel(shop, [...shop.nodesByFile.get("src/price.js")!, ...shop.nodesByFile.get("src/util.js")!].map((n) => n.id)))
    .toMatch(/^<module> \+4$/)                                                                 // two whole files, not the whole folder
  expect(selectionLabel(shop, [])).toBe("")
  expect(selectionLabel(shop, ["gone.js#f"])).toBe("")
})

test("with the tests hidden a folder stands for the files the canvas shows", () => {
  const g = buildIndex(makeGraph({
    files: { "lib/a.test.js": { isTest: true } },
    nodes: ["lib/a.js#f", "lib/a.test.js#t", "lib/b.js#g", "main.js#m"],
    edges: [["lib/a.test.js#t", "lib/a.js#f"], ["main.js#m", "lib/a.js#f"]],
  }))
  expect(nodesInFolder(g, "lib")).toEqual(["lib/a.js#f", "lib/a.test.js#t", "lib/b.js#g"])
  expect(nodesInFolder(g, "lib", false)).toEqual(["lib/a.js#f", "lib/b.js#g"])
  const folder = { id: folderNodeId("lib"), type: "folder" as const, label: "lib", expanded: false, files: 2, dim: false, affected: 0 }
  expect(clickAction(g, folder, true)).toEqual({ type: "select", ids: ["lib/a.js#f", "lib/b.js#g"] })
  expect(clickAction(g, folder)).toEqual({ type: "select", ids: ["lib/a.js#f", "lib/a.test.js#t", "lib/b.js#g"] })
  expect(selectionLabel(g, ["lib/a.js#f", "lib/b.js#g"], true)).toBe("lib/")
  expect(selectionLabel(g, ["lib/a.js#f", "lib/b.js#g"])).toBe("f +1")
  expect(selectionLabel(g, nodesInFolder(g, "lib"))).toBe("lib/")
})

test("the name of a selection made before the tests were hidden", () => {
  const g = buildIndex(makeGraph({
    files: { "lib/a.test.js": { isTest: true } },
    nodes: ["lib/a.js#f", "lib/a.test.js#t", "lib/b.js#g", "main.js#m"],
    edges: [["lib/a.test.js#t", "lib/a.js#f"], ["main.js#m", "lib/a.js#f"]],
  }))
  const folder = nodesInFolder(g, "lib")                                    // picked while the tests were shown
  expect(selectionLabel(g, folder, true)).toBe("lib/")
  expect(selectionLabel(g, folder)).toBe("lib/")
  expect(selectionLabel(g, ["lib/a.js#f", "lib/a.test.js#t"], true)).toBe("f")
  expect(selectionLabel(g, ["lib/a.js#f", "lib/a.test.js#t"])).toBe("f +1")
  expect(selectionLabel(g, ["lib/a.test.js#t"], true)).toBe("t")            // nothing but a test: it keeps its name
})

test("full beam: functions inside their files, entry points on top", () => {
  const m = buildCanvas(shop, reduce(initialState, { type: "showBeam", targets: [PRICE] }))
  expect(m.nodes.filter((n) => n.type === "function").map((n) => n.id).sort()).toEqual([
    "bin/report.js#<module>", "server.js#<module>", "src/cart.js#total", "src/items.js#listItems",
    "src/price.js#base", PRICE, "src/util.js#round", "test/price.test.js#<module>"].sort())
  expect(m.nodes.filter((n) => n.type === "file")).toHaveLength(7)
  expect(m.nodes.filter((n) => n.type === "file").every((n: any) => n.expanded)).toBe(true)
  expect(m.nodes.filter((n) => n.type === "entry").map((n) => n.id)).toEqual([
    "entry:route:GET /items", "entry:script:bin/report.js", "entry:script:server.js"])
  expect(edgeIds(m)).toEqual(expect.arrayContaining([
    "entry:route:GET /items -> src/items.js#listItems", "entry:script:server.js -> server.js#<module>",
    "server.js#<module> -> src/items.js#listItems", `src/items.js#listItems -> ${PRICE}`]))
  expect(m.nodes.some((n: any) => n.dim)).toBe(false)
})

test("full beam without tests", () => {
  const s = { ...reduce(initialState, { type: "showBeam", targets: [PRICE] }), hideTests: true }
  expect(buildCanvas(shop, s).nodes.map((n) => n.id)).not.toContain("test/price.test.js#<module>")
})

test("selection inside the beam dims by the selection's own radius", () => {
  const s = reduce(reduce(initialState, { type: "showBeam", targets: [PRICE] }), { type: "select", ids: ["src/cart.js#total"] })
  const m = buildCanvas(shop, s)
  expect(byId(m, "src/items.js#listItems").dim).toBe(true)
  expect(byId(m, PRICE).dim).toBe(false)
  expect(byId(m, "bin/report.js#<module>").dim).toBe(false)
})

test("beam over budget is cut by distance; a click above draws the next 40 nodes above", () => {
  // the chain c.js#n0 → n1 → … → n399, the target is n200
  const chain = buildIndex(makeGraph({ nodes: chainNodes, edges: chainEdges }))
  let s = reduce(initialState, { type: "showBeam", targets: ["c.js#n200"] })
  let m = buildCanvas(chain, s)
  expect(m.nodes.filter((n) => n.type === "function")).toHaveLength(40)
  const up = byId(m, "more:up").count, down = byId(m, "more:down").count
  expect(up + down).toBe(360)
  expect(Math.abs(up - down)).toBeLessThanOrEqual(1)
  s = reduce(s, { type: "more", direction: "up" })
  m = buildCanvas(chain, s)
  expect(byId(m, "more:up").count).toBe(up - 40)
  expect(byId(m, "more:down").count).toBe(down)
  expect(m.nodes.filter((n) => n.type === "function")).toHaveLength(80)
})

// one target, 100 direct callers, 100 callers of the first caller
const wide = makeGraph({
  nodes: ["t.js#t", ...range(100).map((i) => `c.js#n${i}`), ...range(100).map((i) => `d.js#m${i}`)],
  edges: [...range(100).map((i): [string, string] => [`c.js#n${i}`, "t.js#t"]), ...range(100).map((i): [string, string] => [`d.js#m${i}`, "c.js#n0"])],
})

test("a click on 'more above' draws the next 40 nodes, the nearest first, and keeps the count of the rest", () => {
  const index = buildIndex(wide)
  let s = reduce(initialState, { type: "showBeam", targets: ["t.js#t"] })
  const first = buildCanvas(index, s)
  const drawn = (m: CanvasModel) => m.nodes.filter((n) => n.type === "function").length
  expect(drawn(first)).toBe(40)
  expect(byId(first, "more:up").count).toBe(161)                       // 200 callers, 39 drawn next to the target
  s = reduce(s, { type: "more", direction: "up" })
  const second = buildCanvas(index, s)
  expect(drawn(second)).toBe(80)
  expect(byId(second, "more:up").count).toBe(121)
  expect(second.nodes.some((n) => n.id.startsWith("d.js#"))).toBe(false) // the second layer waits until the first is drawn
  expect(second.radius?.summary.functions).toBe(first.radius?.summary.functions)
})

test("the last click leaves no 'more' node standing for one node", () => {
  // the target and 80 callers: 39 are drawn next to the target, 41 stand behind "more above"
  const many = buildIndex(makeGraph({
    nodes: ["t.js#t", ...range(80).map((i) => `c.js#n${i}`)],
    edges: range(80).map((i): [string, string] => [`c.js#n${i}`, "t.js#t"]),
  }))
  let s = reduce(initialState, { type: "showBeam", targets: ["t.js#t"] })
  expect(byId(buildCanvas(many, s), "more:up").count).toBe(41)
  s = reduce(s, { type: "more", direction: "up" })
  const all = buildCanvas(many, s)                                     // 40 came and one alone was left: it is drawn too
  expect(functionsOf(all)).toHaveLength(81)
  expect(all.nodes.some((n) => n.type === "more")).toBe(false)
})

test("hidden ends of beam edges go to the 'more' nodes; an entry point needs a node on the canvas", () => {
  // the same chain, plus the entry point { id: "script:c.js", kind: "script", nodes: ["c.js#n0"] }
  const chain = buildIndex(makeGraph({
    nodes: chainNodes, edges: chainEdges, entryPoints: [{ id: "script:c.js", kind: "script", nodes: ["c.js#n0"] }],
  }))
  const m = buildCanvas(chain, reduce(initialState, { type: "showBeam", targets: ["c.js#n200"] }))
  expect(edgeIds(m)).toEqual(expect.arrayContaining(["more:up -> c.js#n180", "c.js#n219 -> more:down"]))
  expect(m.nodes.filter((n) => n.type === "entry")).toEqual([])
  expect(m.radius!.summary.entryPoints).toBe(1)                  // the summary counts the whole beam
  expect(m.nodes.filter((n) => n.type === "file").map((n) => n.id)).toEqual(["file:c.js"])
})

test("entry points are dimmed by the selection; a target from a test file survives hidden tests", () => {
  const beam = reduce(initialState, { type: "showBeam", targets: [PRICE] })
  const m = buildCanvas(shop, reduce(beam, { type: "select", ids: ["src/cart.js#total"] }))
  expect(byId(m, "entry:script:bin/report.js").dim).toBe(false)
  expect(byId(m, "entry:route:GET /items").dim).toBe(true)
  const t = { ...reduce(initialState, { type: "showBeam", targets: ["test/price.test.js#<module>"] }), hideTests: true }
  expect(buildCanvas(shop, t).nodes.map((n) => n.id)).toEqual(
    expect.arrayContaining(["file:test/price.test.js", "test/price.test.js#<module>"]))
})

test("clicks in the beam: an entry point selects its nodes, a 'more' node opens the next nodes, a frame stays open", () => {
  const m = buildCanvas(shop, reduce(initialState, { type: "showBeam", targets: [PRICE] }))
  expect(clickAction(shop, byId(m, "entry:route:GET /items"))).toEqual({ type: "select", ids: ["src/items.js#listItems"] })
  expect(clickAction(shop, { id: "more:up", type: "more", label: "", direction: "up", count: 3 })).toEqual({ type: "more", direction: "up" })
  expect(clickAction(shop, { id: "more:down", type: "more", label: "", direction: "down", count: 3 })).toEqual({ type: "more", direction: "down" })
  const ids = shop.nodesByFile.get("src/price.js")!.map((n) => n.id)
  expect(clickAction(shop, byId(m, "file:src/price.js"))).toEqual({ type: "select", ids })
  expect(doubleClickAction(byId(m, "file:src/price.js"), "beam")).toBeNull()
  expect(doubleClickAction(byId(m, "file:src/price.js"), "overview")).toEqual({ type: "toggleFile", path: "src/price.js" })
})

test("the beam view draws one frame per file, with the whole path as its label and the beam's own numbers", () => {
  const m = buildCanvas(shop, reduce(initialState, { type: "showBeam", targets: [PRICE] }))
  expect(m.nodes.filter((n) => n.type === "file").map((n) => n.id)).toEqual([
    "file:bin/report.js", "file:server.js", "file:src/cart.js", "file:src/items.js", "file:src/price.js", "file:src/util.js",
    "file:test/price.test.js"])
  expect(byId(m, "file:src/price.js")).toMatchObject({ label: "src/price.js", expanded: true, functions: 2, entryPoints: 0, isTest: false, affected: 2 })
  expect(byId(m, "file:server.js")).toMatchObject({ label: "server.js", entryPoints: 3, affected: 1 })
  expect(byId(m, "file:test/price.test.js")).toMatchObject({ isTest: true })
  expect(m.nodes.some((n) => n.type === "folder" || n.type === "more")).toBe(false)           // nothing is hidden: no "more" node
  expect(byId(m, "src/util.js#round")).toMatchObject({ parent: "file:src/util.js", isTarget: false, kind: "function" })
  expect(byId(m, PRICE)).toMatchObject({ parent: "file:src/price.js", isTarget: true })
  expect(m.totalNodes).toBe(m.nodes.length)
  expect(m.radius!.targets).toEqual([PRICE])
})

test("an entry point points at each of its nodes on the canvas, once; a link between two functions is summed", () => {
  const m = buildCanvas(shop, reduce(initialState, { type: "showBeam", targets: [PRICE] }))
  expect(byId(m, "entry:route:GET /items")).toMatchObject({ type: "entry", label: "GET /items", kind: "route", dim: false })
  expect(m.edges.find((e) => e.id === "entry:route:GET /items->src/items.js#listItems")).toMatchObject({ count: 1, unsure: false, dim: false })
  expect(edgeIds(m).filter((e) => e.startsWith("entry:"))).toHaveLength(3)                  // POST /items is not affected: no node for it
  // a call and a reference between the same two functions make one edge with the count 2
  const twice = buildIndex(makeGraph({
    nodes: ["a.js#a", "a.js#b"], edges: [["a.js#a", "a.js#b", "call"], ["a.js#a", "a.js#b", "ref", "unsure"]],
  }))
  const edge = buildCanvas(twice, reduce(initialState, { type: "showBeam", targets: ["a.js#b"] })).edges
  expect(edge).toEqual([expect.objectContaining({ id: "a.js#a->a.js#b", count: 2, unsure: false })])
})

// The target t is called by c1 and c2 and, from the test file x.test.js, by t1, t2 and t3
const crowd = buildIndex(makeGraph({
  files: { "x.test.js": { isTest: true } },
  nodes: ["a.js#t", "a.js#c1", "a.js#c2", "x.test.js#t1", "x.test.js#t2", "x.test.js#t3"],
  edges: [["a.js#c1", "a.js#t"], ["a.js#c2", "a.js#t"], ["x.test.js#t1", "a.js#t"], ["x.test.js#t2", "a.js#t"], ["x.test.js#t3", "a.js#t"]],
}))

test("with the tests hidden their nodes are neither drawn nor counted in a 'more' node", () => {
  const beam = reduce(initialState, { type: "showBeam", targets: ["a.js#t"] })
  const all = buildCanvas(crowd, beam, 4)                        // the target and three callers
  expect(functionsOf(all)).toEqual(["a.js#c1", "a.js#c2", "a.js#t", "x.test.js#t1"])
  expect(byId(all, "more:up")).toMatchObject({ count: 2, label: "2 more above" })
  expect(edgeOf(all, "more:up->a.js#t")).toMatchObject({ count: 2 })                           // both hidden callers call t
  const hidden = buildCanvas(crowd, { ...beam, hideTests: true }, 4)
  expect(functionsOf(hidden)).toEqual(["a.js#c1", "a.js#c2", "a.js#t"])
  expect(hidden.nodes.some((n) => n.id === "more:up" || n.id === "file:x.test.js")).toBe(false)
  expect(hidden.radius!.summary.tests).toBe(3)                   // the summary still counts them
})

test("the targets are all drawn, also above the budget; the rest goes into the 'more' nodes", () => {
  const m = buildCanvas(crowd, reduce(initialState, { type: "showBeam", targets: ["a.js#t", "a.js#c1", "a.js#c2"] }), 2)
  expect(functionsOf(m)).toEqual(["a.js#c1", "a.js#c2", "a.js#t"])
  expect(byId(m, "more:up").count).toBe(3)
  expect(m.nodes.some((n) => n.id === "more:down")).toBe(false)               // a "more" node only when there is something to show
  expect(byId(m, "more:up")).not.toHaveProperty("parent")
})

test("a 'more' node never stands for a single node: the node itself is drawn", () => {
  const some = (m: CanvasModel) => m.nodes.some((n) => n.type === "more")
  // an expanded file: three functions and room for two
  const open = { ...initialState, expandedFiles: ["a.js"] }
  expect(functionsOf(buildCanvas(order, open, 2))).toEqual(["a.js#w", "a.js#t", "a.js#u"])
  expect(some(buildCanvas(order, open, 2))).toBe(false)
  expect(byId(buildCanvas(order, open, 1), "more:file:a.js")).toMatchObject({ count: 2 })          // two over: a "more" node as before

  // a beam: t and its five callers, room for five nodes
  const beam = reduce(initialState, { type: "showBeam", targets: ["a.js#t"] })
  const five = buildCanvas(crowd, beam, 5)
  expect(functionsOf(five)).toEqual(["a.js#c1", "a.js#c2", "a.js#t", "x.test.js#t1", "x.test.js#t2", "x.test.js#t3"])
  expect(some(five)).toBe(false)
  expect(byId(buildCanvas(crowd, beam, 4), "more:up")).toMatchObject({ count: 2 })                 // two over

  // one node over on each side: d above a, c below b
  const loop = buildIndex(makeGraph({
    nodes: ["l.js#a", "l.js#b", "l.js#c", "l.js#d"], edges: [["l.js#a", "l.js#b"], ["l.js#b", "l.js#a"], ["l.js#b", "l.js#c"], ["l.js#d", "l.js#a"]],
  }))
  const both = buildCanvas(loop, reduce(initialState, { type: "showBeam", targets: ["l.js#a"] }), 2)
  expect(functionsOf(both)).toEqual(["l.js#a", "l.js#b", "l.js#c", "l.js#d"])
  expect(some(both)).toBe(false)

  // a click that leaves one node behind brings it along: the chain x0 → … → x6, the target is x6
  const line = buildIndex(makeGraph({ nodes: range(7).map((i) => `c.js#x${i}`), edges: range(6).map((i) => [`c.js#x${i}`, `c.js#x${i + 1}`]) }))
  let s = reduce(initialState, { type: "showBeam", targets: ["c.js#x6"] })
  expect(byId(buildCanvas(line, s, 3), "more:up").count).toBe(4)                                   // x6, x5, x4 are drawn
  s = reduce(s, { type: "more", direction: "up" })
  const all = buildCanvas(line, s, 3)                                                              // x3, x2, x1 came and x0 alone was left: it is drawn too
  expect(functionsOf(all)).toHaveLength(7)
  expect(some(all)).toBe(false)
})

test("a beam grows below as well, 40 nodes a click; a node on both sides of the targets is drawn once", () => {
  const chain = buildIndex(makeGraph({ nodes: chainNodes, edges: chainEdges }))
  const start = reduce(initialState, { type: "showBeam", targets: ["c.js#n200"] })
  const down = byId(buildCanvas(chain, start), "more:down").count
  const more = buildCanvas(chain, reduce(reduce(start, { type: "more", direction: "down" }), { type: "more", direction: "down" }))
  expect(byId(more, "more:down").count).toBe(down - 80)
  expect(more.nodes.filter((n) => n.type === "function")).toHaveLength(120)    // the nodes a click draws go on top of the budget
  // a calls b and b calls a: each is above and below the other; the budget lets only a and b in, and each counts once
  const loop = buildIndex(makeGraph({
    nodes: ["l.js#a", "l.js#b", "l.js#c", "l.js#d", "l.js#e", "l.js#f"],
    edges: [["l.js#a", "l.js#b"], ["l.js#b", "l.js#a"], ["l.js#b", "l.js#c"], ["l.js#b", "l.js#f"], ["l.js#d", "l.js#a"], ["l.js#e", "l.js#a"]],
  }))
  const m = buildCanvas(loop, reduce(initialState, { type: "showBeam", targets: ["l.js#a"] }), 2)
  expect(functionsOf(m)).toEqual(["l.js#a", "l.js#b"])
  expect(m.nodes.filter((n) => n.id === "l.js#b")).toHaveLength(1)
  expect([byId(m, "more:up").count, byId(m, "more:down").count]).toEqual([2, 2])               // d and e above, c and f below
  expect(edgeIds(m)).toEqual(expect.arrayContaining(["more:up -> l.js#a", "l.js#b -> more:down", "l.js#a -> l.js#b", "l.js#b -> l.js#a"]))
})

test("a beam keeps unsure links dashed and drops them with 'sure links only'", () => {
  const hub = "src/hub.js#hub.send"
  const beam = reduce(initialState, { type: "showBeam", targets: [hub] })
  expect(functionsOf(buildCanvas(shop, beam))).toEqual(["src/hub.js#hub.send", "src/legacy.js#notify"])
  expect(buildCanvas(shop, beam).edges).toEqual([
    expect.objectContaining({ source: "src/legacy.js#notify", target: hub, unsure: true, count: 1 })])
  expect(functionsOf(buildCanvas(shop, { ...beam, includeUnsure: false }))).toEqual([hub])
})

test("a beam of nodes the graph does not have is empty", () => {
  const m = buildCanvas(shop, reduce(initialState, { type: "showBeam", targets: ["gone.js#f"] }))
  expect(m).toEqual({ nodes: [], edges: [], radius: null, totalNodes: 0 })
  expect(buildCanvas(shop, reduce(initialState, { type: "showBeam", targets: [] }))).toEqual({ nodes: [], edges: [], radius: null, totalNodes: 0 })
})

test("with no selection in the beam nothing is dimmed and the beam stays", () => {
  const cleared = reduce(reduce(initialState, { type: "showBeam", targets: [PRICE] }), { type: "clear" })
  const m = buildCanvas(shop, cleared)
  expect(m.radius).toBeNull()
  expect(m.nodes.some((n: any) => n.dim)).toBe(false)
  expect(m.edges.some((e) => e.dim)).toBe(false)
  expect(functionsOf(m)).toHaveLength(8)
})

test("the beam view shows what the selection picked as its mark, and its edges dim with their ends", () => {
  const picked = reduce(reduce(initialState, { type: "showBeam", targets: [PRICE] }), { type: "select", ids: ["src/cart.js#total"] })
  const m = buildCanvas(shop, picked)
  expect(m.nodes.filter((n: any) => n.isTarget).map((n) => n.id)).toEqual(["src/cart.js#total"])
  expect(byId(m, "file:src/items.js")).toMatchObject({ dim: true, affected: 0 })
  expect(byId(m, "file:src/cart.js")).toMatchObject({ dim: false, affected: 1 })
  expect(byId(m, "file:src/price.js")).toMatchObject({ dim: false, affected: 2 })              // priceOf and base: the beam of total
  expect(edgeOf(m, `src/items.js#listItems->${PRICE}`)!.dim).toBe(true)
  expect(edgeOf(m, `src/cart.js#total->${PRICE}`)!.dim).toBe(false)
  expect(edgeOf(m, "entry:route:GET /items->src/items.js#listItems")!.dim).toBe(true)
})

test("a search hit leads to a beam, or to the overview with a file selected", () => {
  const first = (query: string) => search(shop, query, 1)[0]
  expect(hitActions(shop, first("priceOf"))).toEqual([{ type: "showBeam", targets: [PRICE] }])
  expect(first("/items")).toMatchObject({ type: "entry", label: "GET /items" })
  expect(hitActions(shop, first("/items"))).toEqual([{ type: "showBeam", targets: ["src/items.js#listItems"] }])
  expect(first("src/price.js")).toMatchObject({ type: "file" })
  expect(hitActions(shop, first("src/price.js"))).toEqual([
    { type: "overview" }, { type: "select", ids: shop.nodesByFile.get("src/price.js")!.map((n) => n.id) }])
  expect(hitActions(shop, { type: "node", id: "gone.js#f", label: "f", file: "gone.js" })).toEqual([])
  expect(hitActions(shop, { type: "entry", id: "route:gone", label: "gone", file: "gone.js" })).toEqual([])
  expect(hitActions(shop, { type: "file", id: "gone.js", label: "gone.js", file: "gone.js" })).toEqual([])
})

test("a search hit of an entry point that does not fit the budget selects its nodes in the overview", () => {
  const entries = [41, 40, 3, 2].map((count) => ({ id: `export:big.js#e${count}`, kind: "export" as const, nodes: bigFileNodes.slice(0, count) }))
  const index = buildIndex(makeGraph({ nodes: bigFileNodes, edges: [], entryPoints: entries }))
  const hit = (count: number) => ({ type: "entry" as const, id: `export:big.js#e${count}`, label: `e${count}`, file: "big.js" })
  expect(hitActions(index, hit(41))).toEqual([{ type: "overview" }, { type: "select", ids: bigFileNodes.slice(0, 41) }])
  expect(hitActions(index, hit(40))).toEqual([{ type: "showBeam", targets: bigFileNodes.slice(0, 40) }])
  expect(hitActions(index, hit(3), 2)).toEqual([{ type: "overview" }, { type: "select", ids: bigFileNodes.slice(0, 3) }])
  expect(hitActions(index, hit(2), 2)).toEqual([{ type: "showBeam", targets: bigFileNodes.slice(0, 2) }])
})

test("in a beam with nothing selected the beam's targets carry the mark", () => {
  const beam = reduce(initialState, { type: "showBeam", targets: [PRICE] })
  const marked = (m: CanvasModel) => m.nodes.filter((n: any) => n.isTarget).map((n) => n.id)
  const cleared = buildCanvas(shop, reduce(beam, { type: "clear" }))
  expect(cleared.radius).toBeNull()
  expect(marked(cleared)).toEqual([PRICE])                                 // still the beam of priceOf
  expect(cleared.nodes.some((n: any) => n.dim)).toBe(false)
  expect(marked(buildCanvas(shop, reduce(beam, { type: "select", ids: ["src/cart.js#total"] })))).toEqual(["src/cart.js#total"])   // the mark follows a selection
  expect(marked(buildCanvas(shop, initialState))).toEqual([])              // the overview has no mark without a selection
})

test("a selection the graph does not know leaves the beam as it is with nothing selected", () => {
  const beam = reduce(initialState, { type: "showBeam", targets: [PRICE] })
  const m = buildCanvas(shop, reduce(beam, { type: "select", ids: ["gone.js#f"] }))
  expect(m.radius).toBeNull()
  expect(m.nodes.filter((n: any) => n.isTarget).map((n) => n.id)).toEqual([PRICE])
  expect(m.nodes.some((n: any) => n.dim)).toBe(false)
})

test("the full beam is offered only for a selection within the budget", () => {
  const bigFile = buildIndex(makeGraph({ nodes: bigFileNodes, edges: [] }))
  const radius = (count: number) => buildCanvas(bigFile, { ...initialState, selection: bigFileNodes.slice(0, count) }).radius!
  expect(beamFits(radius(40))).toBe(true)
  expect(beamFits(radius(41))).toBe(false)
  expect(beamFits(radius(3), 2)).toBe(false)
  expect(beamFits(radius(2), 2)).toBe(true)
})

/** The graph of an index with the file gone.js and its node gone.js#f added: the earlier state of a refresh that removed them. */
const withGone = (index: GraphIndex): Graph => {
  const gone = makeGraph({ nodes: ["gone.js#f"], edges: [] })
  return { ...index.graph, files: [...index.graph.files, ...gone.files], nodes: [...index.graph.nodes, ...gone.nodes] }
}

test("state survives a reindex without dangling ids", () => {
  const s = { ...initialState, view: "beam" as const, beamTargets: ["gone.js#f"], selection: ["gone.js#f", PRICE],
              expandedFiles: ["gone.js", "src/price.js"] }
  const carried = carryOver(s, pairNodes(withGone(shop), shop.graph), shop)
  expect(carried.state).toMatchObject({ view: "overview", beamTargets: [], selection: [PRICE], expandedFiles: ["src/price.js"] })
  expect(carried.lost).toBe(0)                                             // a node that is gone is dropped silently
})

test("collapse all returns to the folders of the first view", () => {
  const open = { ...initialState, expandedFiles: ["a.js"], expandedFolders: ["src", "src/a"], extraUp: 2 }
  expect(reduce(open, { type: "collapseAll", folders: ["src"] })).toMatchObject({ expandedFiles: [], expandedFolders: ["src"], extraUp: 0 })
  expect(reduce(open, { type: "collapseAll" })).toMatchObject({ expandedFiles: [], expandedFolders: [] })
})

test("the canvas node that shows a graph node or a file", () => {
  const overview = buildCanvas(shop, initialState)
  expect(standIn(shop, overview, PRICE)).toBe("file:src/price.js")                       // a collapsed file stands for its functions
  expect(fileStandIn(overview, "src/price.js")).toBe("file:src/price.js")
  const open = buildCanvas(shop, { ...initialState, expandedFiles: ["src/price.js"] })
  expect(standIn(shop, open, PRICE)).toBe(PRICE)                                         // the function itself when it is drawn
  expect(standIn(shop, open, "src/price.js#<module>")).toBe("file:src/price.js")         // not drawn (it has no link): its frame
  const folders = buildCanvas(big, { ...initialState, expandedFolders: ["a"] })
  expect(standIn(big, folders, "a/f0.js#f")).toBe("file:a/f0.js")                        // inside an opened folder
  expect(standIn(big, folders, "b/f0.js#f")).toBe("folder:b")                            // inside a collapsed one
  expect(fileStandIn(folders, "b/f0.js")).toBe("folder:b")
  const beam = buildCanvas(shop, reduce(initialState, { type: "showBeam", targets: [PRICE] }))
  expect(standIn(shop, beam, "src/items.js#listItems")).toBe("src/items.js#listItems")
  expect(standIn(shop, beam, "src/store.js#all")).toBeUndefined()                        // the beam shows neither it nor its file
  expect(standIn(shop, overview, "gone.js#f")).toBeUndefined()
  expect(fileStandIn(overview, "gone.js")).toBeUndefined()
})

test("a reindex keeps a folder that still holds a file, keeps the beam while a target is left, and keeps what did not change", () => {
  const s = { ...initialState, expandedFolders: ["a", "gone", "a/b"], view: "beam" as const, beamTargets: ["a/f0.js#f", "gone.js#f"],
              selection: ["a/f0.js#f"], extraUp: 1 }
  const fromBig = pairNodes(withGone(big), big.graph)
  expect(carryOver(s, fromBig, big).state).toMatchObject({ view: "beam", beamTargets: ["a/f0.js#f"], selection: ["a/f0.js#f"], expandedFolders: ["a"], extraUp: 1 })
  expect(carryOver({ ...s, beamTargets: ["gone.js#f"] }, fromBig, big).state).toMatchObject({ view: "overview", beamTargets: [], extraUp: 0, extraDown: 0 })
  const kept = { ...initialState, selection: [PRICE], expandedFiles: ["src/price.js"], hideTests: true, includeUnsure: false }
  expect(carryOver(kept, pairNodes(shop.graph, shop.graph), shop)).toEqual({ state: kept, lost: 0 })
})

test("after a refresh the selection and the beam follow the function, not the id", () => {
  const before = swap("S", "I"), after = swap("I", "S")
  const state = { ...initialState, view: "beam" as const, selection: ["a.ts#C.read"], beamTargets: ["a.ts#C.read"] }
  const carried = carryOver(state, pairNodes(before, after), buildIndex(after))
  expect(carried.state.selection).toEqual(["a.ts#C.read~2"])
  expect(carried.state.beamTargets).toEqual(["a.ts#C.read~2"])
  expect(carried.lost).toBe(0)
})

test("a node whose pair is ambiguous is dropped and counted", () => {
  const after = handlers("3", "4")
  const carried = carryOver({ ...initialState, selection: ["a.ts#h"] }, pairNodes(handlers("1", "2"), after), buildIndex(after))
  expect(carried.state.selection).toEqual([])
  expect(carried.lost).toBe(1)
})

test("an expanded file follows a file moved whole", () => {
  const before = makeGraph({ nodes: ["old.ts#f"], edges: [], files: { "old.ts": { hash: "X" } } })
  const after = makeGraph({ nodes: ["new.ts#f"], edges: [], files: { "new.ts": { hash: "X" } } })
  const carried = carryOver({ ...initialState, expandedFiles: ["old.ts"], selection: ["old.ts#f"] }, pairNodes(before, after), buildIndex(after))
  expect(carried.state.expandedFiles).toEqual(["new.ts"])
  expect(carried.state.selection).toEqual(["new.ts#f"])
})

test("the overview carries the marks, and a new cycle is a link between its files", () => {
  const model = buildCanvas(index, { ...initialState, expandedFiles: ["a.js"] }, 40, report)
  expect(byId(model, "a.js#g")).toMatchObject({ mark: { status: "rewired", noCallers: "sure" } })
  expect(byId(model, "file:a.js")).toMatchObject({ mark: { added: 0, changed: 2, alert: false } })
  expect(byId(model, "file:c.js")).toMatchObject({ mark: { alert: true } })
  expect(edgeOf(model, "file:d.js->file:c.js")).toMatchObject({ mark: "alert", overlay: true, count: 1 })
  expect(buildCanvas(index, initialState).nodes.every((n) => !("mark" in n) || n.mark === undefined)).toBe(true)
})

test("the view 'changes' draws the added and changed functions in their files, in order, with the new link marked", () => {
  const model = buildCanvas(index, reduce(initialState, { type: "changes" }), 40, report)
  expect(model.nodes.filter((n) => n.type === "function").map((n) => n.id)).toEqual(["a.js#f", "a.js#g", "b.js#h", "t.test.js#t"])
  expect(model.nodes.filter((n) => n.type === "file").map((n) => n.id)).toEqual(["file:a.js", "file:b.js", "file:t.test.js"])
  expect(edgeOf(model, "a.js#f->b.js#h")).toMatchObject({ mark: "added" })
  expect(edgeOf(model, "t.test.js#t->a.js#f")?.mark).toBeUndefined()
  expect(model.radius).toBeNull()
  const hidden = buildCanvas(index, { ...reduce(initialState, { type: "changes" }), hideTests: true }, 40, report)
  expect(hidden.nodes.some((n) => n.id === "t.test.js#t")).toBe(false)
  expect(buildCanvas(index, reduce(initialState, { type: "changes" }), 40, null).nodes).toEqual([])
  expect(buildCanvas(index, reduce(initialState, { type: "changes" }), 40, makeReport(g, { base: null })).nodes).toEqual([])
})

test("the view 'changes' keeps the budget: a 'more' node opens the next 40, and never stands for one node", () => {
  const ids = range(100).map((i) => `big.js#n${i}`)
  const big = makeGraph({ nodes: ids, edges: [] })
  const many = (n: number) => makeReport(big, { nodes: ids.slice(0, n).map((id) => ({ status: "added" as const, id })) })
  const drawn = (state: CanvasState, n: number) => {
    const model = buildCanvas(buildIndex(big), state, 40, many(n))
    return [model.nodes.filter((x) => x.type === "function").length, model.nodes.find((x) => x.id === "more:changes")?.label]
  }
  const first = reduce(initialState, { type: "changes" })
  expect(drawn(first, 100)).toEqual([40, "60 more changes"])
  expect(drawn(reduce(first, { type: "more", direction: "changes" }), 100)).toEqual([80, "20 more changes"])
  expect(drawn(first, 41)).toEqual([41, undefined])
})

test("a click in the view 'changes' selects a function and dims what its radius does not reach", () => {
  const state = reduce(reduce(initialState, { type: "changes" }), { type: "select", ids: ["b.js#h"] })
  const model = buildCanvas(index, state, 40, report)
  expect(byId(model, "b.js#h")).toMatchObject({ isTarget: true, dim: false })
  expect(byId(model, "a.js#g")).toMatchObject({ dim: true })
  expect(model.radius?.targets).toEqual(["b.js#h"])
})

test("a collapsed folder sums marks and an alert on an existing edge leaves the edge count alone", () => {
  const changes = makeReport(big.graph, {
    nodes: [{ status: "added", id: "a/f0.js#f" }, { status: "changed", id: "a/f1.js#f" }],
    findings: [{ kind: "cycle", state: "new", files: ["a/f0.js", "b/f0.js"], links: [],
      newLinks: [link("a/f0.js", "b/f0.js"), link("a/f1.js", "b/f1.js")] }],
  })
  const model = buildCanvas(big, initialState, 40, changes)
  expect(byId(model, "folder:a").mark).toEqual({ added: 1, changed: 1, alert: true })
  expect(model.edges).toEqual([expect.objectContaining({ id: "folder:a->folder:b", count: 50, mark: "alert" })])
  expect(model.edges[0].overlay).toBeUndefined()
})
