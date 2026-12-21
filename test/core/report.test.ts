import { expect, test } from "vitest"
import { buildReport } from "../../src/core/changes/report.js"
import { parseLayers, type LayerRule } from "../../src/core/changes/layers.js"
import { blastRadius } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { BaseInfo, ChangeReport, FileImport, GraphNode } from "../../src/core/model.js"
import { makeGraph } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const HEAD: BaseInfo = { kind: "git", commit: "a".repeat(40), label: "HEAD", subject: "First", why: "uncommitted" }
const report = (before: Record<string, string> | null, after: Record<string, string>, rules: LayerRule[] | null = null) => {
  const current = indexProject(tree(after))
  return { current, report: buildReport(before && indexProject(tree(before)), current, rules, before && HEAD) }
}
const kinds = (r: ChangeReport) => r.findings.map((f) => `${f.kind} ${f.state}`)

test("'affected' is one common radius: a caller of two changed functions is counted once", () => {
  const files = (tax: string, total: string) => ({
    "tax.ts": `export function tax(n: number) { return n * ${tax} }\n`,
    "total.ts": `import { tax } from "./tax"\nexport function total(n: number) { return ${total} + tax(n) }\n`,
    "order.ts": 'import { total } from "./total"\nexport function order() { return total(100) }\n',
    "main.ts": 'import { order } from "./order"\norder()\n' })
  const { current, report: r } = report(files("0.2", "n"), files("0.3", "n + 1"))
  const index = buildIndex(current)
  expect(r.nodes.map((c) => `${c.status} ${c.id}`)).toEqual(["changed tax.ts#tax", "changed total.ts#total"])
  expect(r.affected).toEqual(blastRadius(index, ["tax.ts#tax", "total.ts#total"]).summary)
  const apart = blastRadius(index, ["tax.ts#tax"]).summary.functions + blastRadius(index, ["total.ts#total"]).summary.functions
  expect(r.affected!.functions).toBeLessThan(apart)
  expect(r).toMatchObject({ schemaVersion: 3, base: HEAD, graph: current.generatedAt, layers: null, warnings: [] })
})

test("changed top-level code is a target of 'affected'; a function that only moved is not", () => {
  const run = report({ "m.ts": "start(1)\nexport function start(n: number) {}\n" }, { "m.ts": "start(2)\nexport function start(n: number) {}\n" })
  expect(run.report.affected).toEqual(blastRadius(buildIndex(run.current), ["m.ts#<module>"]).summary)
  const moved = report({ "a.ts": "export const k = 1\nexport function f() { return 1 }\n", "b.ts": "export const z = 1\n" },
    { "a.ts": "export const k = 1\n", "b.ts": "export const z = 1\nexport function f() { return 1 }\n" })
  expect([moved.report.nodes.map((c) => c.status), moved.report.affected]).toEqual([["moved"], null])
})

test("nothing to compare with: only the checks of the current state, every finding 'now'", () => {
  const { report: r } = report(null, { "package.json": '{ "type": "module" }', "a.js": 'import "./b.js"\nimport "./gone.js"\nfunction orphan() {}\nexport const x = 1\n', "b.js": 'import "./a.js"\n' })
  expect([r.base, r.nodes, r.files, r.affected]).toEqual([null, [], [], null])
  expect(kinds(r)).toEqual(["cycle now", "no-callers now", "missing-import now"])
})

test("a finding that was there before is 'old'; one the change brought is 'new'", () => {
  const before = {
    "package.json": '{ "type": "module" }',
    "a.js": 'import "./b.js"\nfunction oldOrphan() {}\nexport function keep() { return helper() }\nfunction helper() {}\nkeep()\n', "b.js": 'import "./a.js"\n',
    "c.js": 'import "./missing.js"\n' }
  const after = { ...before,
    "a.js": 'import "./b.js"\nfunction oldOrphan() {}\nexport function keep() { return 1 }\nfunction helper() {}\nfunction fresh() {}\nkeep()\n',
    "d.js": 'import "./e.js"\n', "e.js": 'import "./d.js"\nimport "./nowhere.js"\n', "lonely.js": "export function alone() {}\n" }
  const { report: r } = report(before, after)
  expect(r.findings.map((f) => `${f.kind} ${f.state} ${f.kind === "cycle" ? f.files.join("+") : f.kind === "no-callers" ? f.node : f.kind === "missing-import" ? f.specifier : f.kind === "unimported-file" ? f.file : ""}`)).toEqual([
    "cycle new d.js+e.js",                   // two new files that import each other: a cycle, and neither is "a new file nothing imports"
    "cycle old a.js+b.js",
    "no-callers new a.js#helper",            // sure; it lost its last caller
    "no-callers new a.js#fresh",             // sure; added without a caller
    "no-callers old a.js#oldOrphan",         // sure; it was there before
    "no-callers new lonely.js#alone",        // unsure (exported): after the sure ones
    "unimported-file new lonely.js",
    "missing-import new ./nowhere.js",
    "missing-import old ./missing.js",
  ])
})

test("a cycle that grew is new and says which imports widened it", () => {
  const imp = (from: string, to: string): FileImport => ({ from, to, line: 1 })
  const g = (files: string[], imports: FileImport[]) => makeGraph({ nodes: files.map((f) => `${f}#<module>`), edges: [], imports })
  const before = g(["a.js", "b.js", "c.js"], [imp("a.js", "b.js"), imp("b.js", "a.js")])
  const after = g(["a.js", "b.js", "c.js"], [imp("a.js", "b.js"), imp("b.js", "c.js"), imp("c.js", "a.js"), imp("b.js", "a.js")])
  expect(buildReport(before, after, null, HEAD).findings).toEqual([
    { kind: "cycle", state: "new", files: ["a.js", "b.js", "c.js"], links: after.imports, newLinks: [imp("b.js", "c.js"), imp("c.js", "a.js")] }])
})

test("layer rules of today are applied to the earlier state: a breach that was there is 'old'", () => {
  const rules = parseLayers([{ name: "ui", files: ["ui/**"] }, { name: "db", files: ["db/**"] }])!
  const base = { "package.json": '{ "type": "module" }', "db/users.js": "export function findAll() {}\n",
    "ui/old.js": 'import { findAll } from "../db/users.js"\nexport function old() { return findAll() }\n' }
  const { report: r } = report(base, { ...base, "ui/fresh.js": 'import { findAll } from "../db/users.js"\nexport function fresh() { return findAll() }\n' }, rules)
  expect(r.findings.filter((f) => f.kind === "layer").map((f) => `${f.state} ${f.kind === "layer" && f.from}`)).toEqual(["new ui/fresh.js", "old ui/old.js"])
  expect(r.layers).toEqual([{ name: "ui", files: 2 }, { name: "db", files: 1 }])
})

test("ten thousand functions are compared in well under two seconds", () => {
  const big = (edit: boolean) => {
    const nodes: string[] = [], edges: [string, string][] = [], node: Record<string, Partial<GraphNode>> = {}
    for (let i = 0; i < 10_000; i++) {
      const id = `src/f${i % 400}.ts#fn${i}`
      nodes.push(id)
      node[id] = { hash: edit && i % 20 === 0 ? `e${i}` : `h${i}` }
      for (const d of [1, 7, 31]) if (i + d < 10_000 && !(edit && i % 50 === 0 && d === 7)) edges.push([id, `src/f${(i + d) % 400}.ts#fn${i + d}`])
    }
    return makeGraph({ nodes, edges, node })
  }
  const before = big(false), after = big(true)
  const started = performance.now()
  const r = buildReport(before, after, null, HEAD)
  const ms = performance.now() - started
  console.log(`buildReport on 10 000 functions: ${ms.toFixed(0)} ms`)
  expect(r.nodes.filter((c) => c.status === "changed")).toHaveLength(500)
  expect(ms).toBeLessThan(2000)
})

test("moving a whole file preserves a cycle and its links, and keeps an uncalled function old", () => {
  const graph = (path: string) => makeGraph({
    nodes: ["a#<module>", path + "#f"], files: { [path]: { hash: "same" } }, edges: [],
    imports: [{ from: "a", to: path, line: 1 }, { from: path, to: "a", line: 1 }],
  })
  const current = graph("moved")
  const report = buildReport(graph("b"), current, null, HEAD, ["warning"])
  expect(report.findings).toEqual([
    { kind: "cycle", state: "old", files: ["a", "moved"], links: current.imports, newLinks: [] },
    { kind: "no-callers", state: "old", node: "moved#f", reason: "local", certainty: "sure" },
  ])
  expect(report.warnings).toEqual(["warning"])
})

test("a previously skipped file is not a new unimported file", () => {
  const earlier = makeGraph({ nodes: [], edges: [] })
  earlier.skipped.push({ path: "b", reason: "too-large" })
  const after = makeGraph({ nodes: ["b#<module>"], edges: [] })
  const report = buildReport(earlier, after, null, HEAD)
  expect(report.files).toEqual([{ status: "read", path: "b", reason: "too-large" }])
  expect(report.findings).toEqual([])
})
