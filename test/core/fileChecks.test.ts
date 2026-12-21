import { expect, test } from "vitest"
import { importCycles } from "../../src/core/changes/cycles.js"
import { missingImports, unimportedNewFiles } from "../../src/core/changes/fileChecks.js"
import { pairNodes } from "../../src/core/changes/pair.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { FileImport } from "../../src/core/model.js"
import { makeGraph } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const imp = (from: string, to: string, extra: Partial<FileImport> = {}): FileImport => ({ from, to, line: 1, ...extra })
const withImports = (files: string[], imports: FileImport[]) => makeGraph({ nodes: files.map((f) => `${f}#<module>`), edges: [], imports })

test("two files that import each other are one cycle; a longer ring is one cycle of all its files", () => {
  expect(importCycles(withImports(["a.js", "b.js", "c.js"], [imp("a.js", "b.js"), imp("b.js", "a.js"), imp("b.js", "c.js")])))
    .toEqual([{ files: ["a.js", "b.js"], links: [imp("a.js", "b.js"), imp("b.js", "a.js")] }])
  const ring = importCycles(withImports(["a.js", "b.js", "c.js", "d.js"], [imp("a.js", "b.js"), imp("b.js", "c.js"), imp("c.js", "a.js"), imp("c.js", "d.js")]))
  expect(ring.map((c) => c.files)).toEqual([["a.js", "b.js", "c.js"]])
})

test("a type-only import and a load inside a function do not close a cycle", () => {
  expect(importCycles(withImports(["a.ts", "b.ts"], [imp("a.ts", "b.ts"), imp("b.ts", "a.ts", { typeOnly: true })]))).toEqual([])
  expect(importCycles(withImports(["a.ts", "b.ts"], [imp("a.ts", "b.ts"), imp("b.ts", "a.ts", { lazy: true })]))).toEqual([])
})

test("a file that imports itself is no cycle and adds no link to one", () => {
  expect(importCycles(withImports(["a.js", "b.js"], [imp("a.js", "a.js"), imp("a.js", "b.js")]))).toEqual([])
  expect(importCycles(withImports(["a.js", "b.js"], [imp("a.js", "a.js"), imp("a.js", "b.js"), imp("b.js", "a.js")])))
    .toEqual([{ files: ["a.js", "b.js"], links: [imp("a.js", "b.js"), imp("b.js", "a.js")] }])
})

test("two rings that share no file are two cycles; a chain of 5 000 files is none and does not overflow", () => {
  const two = [imp("a.js", "b.js"), imp("b.js", "a.js"), imp("x.js", "y.js"), imp("y.js", "x.js")]
  expect(importCycles(withImports(["a.js", "b.js", "x.js", "y.js"], two)).map((c) => c.files)).toEqual([["a.js", "b.js"], ["x.js", "y.js"]])
  const names = Array.from({ length: 5000 }, (_, i) => `f${i}.js`)
  expect(importCycles(withImports(names, names.slice(1).map((to, i) => imp(names[i], to))))).toEqual([])
})

test("through the indexer: two files that only re-export each other are one cycle and give no link between functions", () => {
  const graph = indexProject(tree({
    "package.json": '{ "type": "module", "main": "a.js" }',
    "a.js": 'export { b } from "./b.js"\nexport function a() {}\n', "b.js": 'export { a } from "./a.js"\nexport function b() {}\n' }))
  expect(importCycles(graph).map((c) => c.files)).toEqual([["a.js", "b.js"]])
  expect(graph.edges.filter((e) => e.kind !== "import")).toEqual([])
})

test("a new file nothing imports is reported; a new test, a new script and a new imported file are not", () => {
  const before = indexProject(tree({ "package.json": '{ "type": "module" }', "main.js": 'import "./used.js"\n', "used.js": "export function u() {}\nu()\n" }))
  const after = indexProject(tree({
    "package.json": '{ "type": "module" }', "main.js": 'import "./used.js"\nimport "./wired.js"\n', "used.js": "export function u() {}\nu()\n",
    "wired.js": "export function w() {}\n", "lonely.js": "export function l() {}\n", "lonely.test.js": "export function t() {}\n",
    "tool.js": "function run() {}\nrun()\n", "selfish.js": 'import "./selfish.js"\nexport function s() {}\n' }))
  expect(unimportedNewFiles(after, pairNodes(before, after))).toEqual(["lonely.js", "selfish.js"])   // its own import does not count
  expect(unimportedNewFiles(after, pairNodes(after, after))).toEqual([])
})

test("an import of a project file that is not there", () => {
  const graph = indexProject(tree({ "a.js": 'import "./gone.js"\nimport "./gone.js"\nimport "./b.js"\n', "b.js": "" }))
  expect(missingImports(graph)).toEqual([{ file: "a.js", specifier: "./gone.js" }])
})

test("overlapping rings share a component and keep the order and lines of their eager imports", () => {
  const links = [imp("b", "a"), imp("a", "b", { line: 3 }), imp("a", "b", { line: 4 }), imp("c", "a"), imp("b", "c")]
  const graph = withImports(["c", "a", "b", "d"], [...links, imp("c", "a", { lazy: true }), imp("d", "b"), imp("b", "c", { typeOnly: true })])
  expect(importCycles(graph)).toEqual([{ files: ["a", "b", "c"], links }])
})

test("a moved file and files imported only lazily or as types are not unimported", () => {
  const before = makeGraph({ nodes: [], files: { "old.ts": { hash: "same" } }, edges: [] })
  const after = withImports(["new.ts", "types.ts", "lazy.ts"], [
    imp("new.ts", "types.ts", { typeOnly: true }), imp("new.ts", "lazy.ts", { lazy: true }),
  ])
  after.files[0].hash = "same"
  expect(unimportedNewFiles(after, pairNodes(before, after))).toEqual([])
})
