import { expect, test } from "vitest"
import { diffGraphs } from "../../src/core/changes/diff.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { EntryPoint, NodeChange } from "../../src/core/model.js"
import { edgeList, makeGraph } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const diff = (before: Record<string, string>, after: Record<string, string>) => {
  const a = indexProject(tree(before)), b = indexProject(tree(after))
  const d = diffGraphs(a, b)
  const name = (c: NodeChange) => (c.node?.name ?? b.nodes.find((n) => n.id === c.id)!.name).split(".").pop()
  return { ...d, statuses: d.nodes.map((c) => `${c.status} ${c.id}`), short: d.nodes.map((c) => `${c.status} ${name(c)}`),
    fileList: d.files.map((f) => `${f.status} ${f.path}`), added: edgeList({ ...b, edges: d.edges.added }), removed: edgeList({ ...b, edges: d.edges.removed }) }
}
const PRICE = "export function price() { return 1 }\n"

test("the same tree in two folders: nothing changed", () => {
  const files = { "a.ts": PRICE, "b.ts": 'import { price } from "./a"\nexport function total() { return price() }\ntotal()\n' }
  const d = diff(files, files)
  expect([d.nodes, d.files, d.edges, d.entryPoints]).toEqual([[], [], { added: [], removed: [] }, { added: [], changed: [], removed: [] }])
})

test("two functions moved and renamed are removed and added, never 'moved'", () => {
  const d = diff(
    { "a.ts": "export function one() { return 1 }\nexport function two() { return 1 }\n", "b.ts": "export const k = 0\n" },
    { "a.ts": "", "b.ts": "export const k = 0\nexport function uno() { return 1 }\nexport function dos() { return 1 }\n" })
  expect(d.statuses.sort()).toEqual(["added b.ts#dos", "added b.ts#uno", "removed a.ts#one", "removed a.ts#two"])
})

test("a function moved without an edit: it is 'moved', its caller and the top-level code of the three files have no status", () => {
  const d = diff(
    { "a.ts": "export const unit = 1\n" + PRICE, "b.ts": "export const rate = 2\n", "total.ts": 'import { price } from "./a"\nexport function total() { return price() }\n' },
    { "a.ts": "export const unit = 1\n", "b.ts": "export const rate = 2\n" + PRICE, "total.ts": 'import { price } from "./b"\nexport function total() { return price() }\n' })
  expect(d.nodes).toEqual([{ status: "moved", id: "b.ts#price", before: "a.ts#price" }])
  expect(d.files).toEqual([
    { status: "changed", path: "a.ts" }, { status: "changed", path: "b.ts" },
    { status: "changed", path: "total.ts", imports: { added: ["b.ts"], removed: ["a.ts"] } }])
  expect([d.added, d.removed]).toEqual([[], []])
})

test("a file moved whole: its function is 'moved', its empty top-level code has no status, the file is 'moved'", () => {
  const d = diff({ "old.ts": PRICE, "keep.ts": "export const k = 1\n" }, { "new.ts": PRICE, "keep.ts": "export const k = 1\n" })
  expect(d.nodes).toEqual([{ status: "moved", id: "new.ts#price", before: "old.ts#price" }])
  expect(d.files).toEqual([{ status: "moved", path: "new.ts", before: "old.ts" }])
})

test("a re-export that now points elsewhere: the caller's calls changed, and nothing else", () => {
  const files = (target: string) => ({
    "a.ts": PRICE, "b.ts": "export function price() { return 2 }\n", "index.ts": `export { price } from "./${target}"\n`,
    "total.ts": 'import { price } from "./index"\nexport function total() { return price() }\n' })
  const d = diff(files("a"), files("b"))
  expect(d.nodes).toEqual([{ status: "rewired", id: "total.ts#total" }])
  expect([d.added, d.removed]).toEqual([["total.ts#total -> b.ts#price call sure"], ["total.ts#total -> a.ts#price call sure"]])
  expect(d.files).toEqual([{ status: "changed", path: "index.ts", imports: { added: ["b.ts"], removed: ["a.ts"] } }])
})

test("a static and an instance method of one name that swapped places: no change", () => {
  const k = (first: string, second: string) => ({ "k.ts": `export class K {\n  ${first}\n  ${second}\n}\n` })
  const d = diff(k("static read() { return 1 }", "read() { return 2 }"), k("read() { return 2 }", "static read() { return 1 }"))
  expect([d.nodes, d.fileList]).toEqual([[], ["changed k.ts"]])
})

const withInner = (first: number, second: number, swap = false) => {
  const method = (n: number) => `read() { function inner() { return ${n} } return inner() }`
  const methods = [`static ${method(first)}`, method(second)]
  return { "k.ts": `export class K {\n  ${(swap ? methods.reverse() : methods).join("\n  ")}\n}\n` }
}

test("swapping methods with identical inner functions does not rewire either method", () => {
  const d = diff(withInner(1, 1), withInner(1, 1, true))
  expect([d.nodes, d.edges]).toEqual([[], { added: [], removed: [] }])
  expect(d.pairing.after("k.ts#K.read.inner")?.after).toBe("k.ts#K.read~2.inner")
})

test("inner functions edited while their methods swap keep their own earlier source", () => {
  const d = diff(withInner(1, 2), withInner(3, 4, true))
  expect(d.nodes.map(n => [n.status, n.id, n.before, n.node?.startLine])).toEqual([
    ["changed", "k.ts#K.read.inner", "k.ts#K.read~2.inner", 3],
    ["changed", "k.ts#K.read~2.inner", "k.ts#K.read.inner", 2],
  ])
  expect(d.pairing.pairs.some(p => p.ambiguous)).toBe(false)
  expect(d.edges).toEqual({ added: [], removed: [] })
})

test("one of two same-named methods edited: that one is changed, and the report keeps what it was", () => {
  const k = (body: string) => ({ "k.ts": `export class K {\n  static read() { return 1 }\n  /** Reads. */\n  read(a) { return ${body} }\n}\n` })
  const d = diff(k("2"), k("3"))
  expect(d.nodes).toEqual([{ status: "changed", id: "k.ts#K.read~2",
    node: { kind: "method", name: "K.read~2", file: "k.ts", startLine: 4, endLine: 4, signature: expect.stringContaining("read(a)"), doc: "Reads." } }])
})

test("a comment above a function edited: no node changed, the file changed", () => {
  const d = diff({ "a.ts": "/** Adds. */\nexport function add(x) { return x + 1 }\n" }, { "a.ts": "/** Adds one. */\nexport function add(x) { return x + 1 }\n" })
  expect([d.nodes, d.fileList]).toEqual([[], ["changed a.ts"]])
})

test("a function added to a file, a method to a class, an inner function to an outer one: only the three are in the report; removing them likewise", () => {
  const base = { "a.ts": "export function f() {}\n\nexport class K {\n  m() {}\n}\n\nexport function outer() {\n  const a = 1\n  return a\n}\n" }
  const more = { "a.ts": "export function f() {}\n\nexport function g() {}\n\nexport class K {\n  m() {}\n\n  n() {}\n}\n\nexport function outer() {\n  const a = 1\n  function inner() { return 2 }\n  return a\n}\n" }
  expect(diff(base, more).short).toEqual(["added g", "added n", "added inner"])
  expect(diff(more, base).short).toEqual(["removed g", "removed n", "removed inner"])
})

test("only import and export lines changed: no node; the file names what it gained and lost. A changed line that runs: the top-level code", () => {
  const before = { "a.ts": 'import { x } from "./b"\nexport function f() { return x }\n', "b.ts": "export const x = 1\n", "c.ts": "export const y = 2\n",
    "d.js": 'const fs = require("fs")\nfunction g() { return fs }\nmodule.exports = { g }\n' }
  const after = { ...before, "a.ts": 'import { x } from "./b"\nimport { y } from "./c"\nimport pg from "pg"\nexport function f() { return x }\n',
    "d.js": 'const path = require("path")\nfunction g() { return fs }\nmodule.exports = { g }\n' }
  const d = diff(before, after)
  expect(d.nodes).toEqual([])
  expect(d.files).toEqual([
    { status: "changed", path: "a.ts", imports: { added: ["c.ts", "pg"], removed: [] } },
    { status: "changed", path: "d.js", imports: { added: ["node:path"], removed: ["node:fs"] } }])
  const run = diff({ "m.ts": "start(1)\nfunction start(n) {}\n" }, { "m.ts": "start(2)\nfunction start(n) {}\n" })
  expect(run.statuses).toEqual(["changed m.ts#<module>"])
})

test("a file that became too large to read is 'unread'; its functions are not called removed", () => {
  const small = { "a.js": "function a() { return big() }\n", "big.js": "function big() {}\nbig()\n" }      // big.js runs code: a script
  const large = { ...small, "big.js": "function big() {}\nbig()\n" + "//".padEnd(512 * 1024, "x") + "\n" }
  const none = [[], [], [], { added: [], changed: [], removed: [] }]
  const d = diff(small, large)
  expect(d.files).toEqual([{ status: "unread", path: "big.js", reason: "too-large" }])
  // nothing of that file is in the comparison: a() is not "rewired", its lost link and the script of big.js are not "removed"
  expect([d.statuses, d.added, d.removed, d.entryPoints]).toEqual(none)
  const back = diff(large, small)
  expect(back.files).toEqual([{ status: "read", path: "big.js", reason: "too-large" }])
  expect([back.statuses, back.added, back.removed, back.entryPoints]).toEqual(none)
})

test("links are compared after translation; an end that is gone keeps its earlier id and says so", () => {
  const before = makeGraph({ nodes: ["a.js#f", "a.js#g", "a.js#h"], edges: [["a.js#f", "a.js#g"], ["a.js#f", "a.js#h"]] })
  const after = makeGraph({ nodes: ["a.js#f", "a.js#h"], edges: [["a.js#f", "a.js#h"]] })
  const d = diffGraphs(before, after)
  expect(d.edges.removed).toEqual([expect.objectContaining({ from: "a.js#f", to: "a.js#g", toGone: true })])
  expect(d.nodes.map((c) => `${c.status} ${c.id}`)).toEqual(["rewired a.js#f", "removed a.js#g"])
})

test("entry points: a route whose handler was replaced is 'changed'; two routes of one label that swapped are not", () => {
  const route = (id: string, node: string): EntryPoint => ({ id, kind: "route", label: "GET /a", nodes: [node], detector: "express", file: "s.js", line: 1 })
  const g = (entryPoints: EntryPoint[]) => ({ ...makeGraph({ nodes: ["s.js#one", "s.js#two", "s.js#three"], edges: [] }), entryPoints })
  expect(diffGraphs(g([route("route:GET /a", "s.js#one")]), g([route("route:GET /a", "s.js#two")])).entryPoints)
    .toEqual({ added: [], changed: ["route:GET /a"], removed: [] })
  expect(diffGraphs(g([route("route:GET /a", "s.js#one"), route("route:GET /a~2", "s.js#two")]), g([route("route:GET /a", "s.js#two"), route("route:GET /a~2", "s.js#one")])).entryPoints)
    .toEqual({ added: [], changed: [], removed: [] })
  const gone = diffGraphs(g([route("route:GET /a", "s.js#one")]), g([{ ...route("route:GET /b", "s.js#one"), label: "GET /b" }])).entryPoints
  expect([gone.added, gone.removed.map((e) => e.id)]).toEqual([["route:GET /b"], ["route:GET /a"]])
})

test("changing only lines or unsure links does not rewire a caller, changing a sure ref does", () => {
  const nodes = ["a.ts#f", "a.ts#g"]
  const a = makeGraph({ nodes, edges: [["a.ts#f", "a.ts#g", "ref"], ["a.ts#g", "a.ts#f", "call", "unsure"]] })
  const b = makeGraph({ nodes, edges: [["a.ts#f", "a.ts#g", "ref"]] })
  b.edges[0].lines = [9]
  const d = diffGraphs(a, b)
  expect(d.nodes).toEqual([])
  expect(d.edges.removed).toEqual([a.edges[1]])
  expect(diffGraphs(b, makeGraph({ nodes, edges: [["a.ts#f", "a.ts#g", "call"]] })).nodes)
    .toEqual([{ status: "rewired", id: "a.ts#f" }])
})

test("an edge keeps both names, kind and certainty even if an id contains a separator", () => {
  const x = "a#x", y = "a#y", z = "a#z", xy = x + "\n" + y, yz = y + "\n" + z
  const nodes = [x, y, z, xy, yz]
  const before = makeGraph({ nodes, edges: [[x, yz], [x, z, "ref"], [x, z, "call", "unsure"], [x, z]] })
  const after = makeGraph({ nodes, edges: [[x, z, "ref"], [xy, z], [x, z], [x, z, "import"]] })
  expect(diffGraphs(before, after).edges).toEqual({
    added: [after.edges[1], after.edges[3]], removed: [before.edges[0], before.edges[2]],
  })
})

test("a removed overload and its replacement at the same id have distinct edges", () => {
  const f = "a.ts#f", old = "a.ts#m", kept = "a.ts#m~2"
  const a = makeGraph({ nodes: [f, old, kept], edges: [[f, old]], node: { [old]: { hash: "gone" }, [kept]: { hash: "same" } } })
  const b = makeGraph({ nodes: [f, old], edges: [[f, old]], node: { [old]: { hash: "same" } } })
  const d = diffGraphs(a, b)
  expect(d.nodes.map(n => [n.status, n.id])).toEqual([["rewired", f], ["removed", old]])
  expect(d.edges.removed[0]).toMatchObject({ from: f, to: old, toGone: true })
  expect(d.edges.added).toEqual(b.edges)
})
