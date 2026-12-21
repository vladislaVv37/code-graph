import { expect, test } from "vitest"
import { findNoCallers } from "../../src/core/changes/noCallers.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { makeGraph } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const found = (files: Record<string, string>) => {
  const index = buildIndex(indexProject(tree(files)))
  return findNoCallers(index).map((f) => { const n = index.nodeById.get(f.node)!; return `${n.file}:${n.name.split(".").pop()} ${f.reason} ${f.certainty}` }).sort()
}

test("no callers: sure for a local function; unsure for an exported one, a global one and one only tests call", () => {
  expect(found({
    "mod.ts": "export function used() { return helper() }\nfunction helper() { return 1 }\nfunction orphan() { return 2 }\nexport function offered() { return 3 }\n",
    "main.ts": 'import { used, offered } from "./mod"\nused()\n',
    "page.js": "function onClick() {}\nfunction wired() {}\nwired()\n",
    "lib.ts": "export function onlyTested() { return 1 }\n",
    "lib.test.ts": 'import { onlyTested } from "./lib"\nonlyTested()\n',
  })).toEqual([
    "lib.ts:onlyTested only-tests unsure",
    "mod.ts:offered exported unsure",          // its name stands in an import line of main.ts, and nothing calls it or passes it on
    "mod.ts:orphan local sure",
    "page.js:onClick global unsure",
  ])
})

test("a nested function nobody calls is found; a class used only through a static method is not", () => {
  expect(found({
    "a.ts": "export function outer() {\n  function inner() { return 1 }\n  return 2\n}\nexport class Box {\n  static make() { return 1 }\n}\nclass Spare {\n  m() {}\n}\n",
    "main.ts": 'import { outer, Box } from "./a"\nouter()\nBox.make()\n',
  })).toEqual(["a.ts:Spare local sure", "a.ts:inner local sure"])
})

test("methods and functions written as properties of an object are not checked", () => {
  expect(found({
    "a.ts": "export const api = { get() { return 1 } }\nexport class K {\n  m() {}\n}\nconst local = { run() {} }\n",
    "main.ts": 'import { K } from "./a"\nnew K()\n',
  })).toEqual([])
})

test("a class whose method may be called by name on an untyped value is 'possibly called by name'", () => {
  expect(found({ "a.ts": "class Store {\n  find() { return 1 }\n}\nexport function use(x: any) { return x.find() }\nuse(null)\n" }))
    .toEqual(["a.ts:Store name-only unsure"])
})

test("the exports of the file named in `main` are entry points, not findings; so is the function of a script another file takes a type from", () => {
  expect(found({
    "package.json": '{ "type": "module", "main": "a.js" }',
    "a.js": 'export { b } from "./b.js"\nexport function a() {}\n', "b.js": 'export { a } from "./a.js"\nexport function b() {}\n',
  })).toEqual([])
  expect(found({
    "scripts/job.ts": "export interface Job { id: string }\nexport function run() {}\nrun()\n",
    "src/use.ts": 'import type { Job } from "../scripts/job"\nexport const j: Job = { id: "1" }\n',
  })).toEqual([])
})

test("recursive links stay in the family, an outside unsure reference reaches all enclosing nodes", () => {
  const graph = makeGraph({
    nodes: ["a#nested", "a#outer", "a#inner", "b#<module>"],
    node: { "a#nested": { parent: "a#inner" }, "a#inner": { parent: "a#outer" } },
    edges: [["a#nested", "a#outer"], ["a#inner", "a#nested"], ["a#outer", "a#inner"]],
  })
  expect(findNoCallers(buildIndex(graph))).toEqual([{ node: "a#outer", reason: "local", certainty: "sure" }])
  graph.edges.push({ from: "b#<module>", to: "a#nested", kind: "ref", certainty: "unsure", lines: [1] })
  expect(findNoCallers(buildIndex(graph))).toEqual([])
})

test("entry points and ordered reasons propagate through a method to an exported class", () => {
  const graph = makeGraph({
    nodes: ["a#K", "a#K.m", "test#<module>"], files: { test: { isTest: true } },
    node: { "a#K": { kind: "class", exported: true }, "a#K.m": { kind: "method", parent: "a#K" } },
    edges: [["test#<module>", "a#K.m"]],
    unresolved: [{ name: "m", reason: "builtin-name", candidates: ["a#K.m"], sites: [] }],
    entryPoints: [{ id: "custom:run", kind: "custom", nodes: ["a#K.m"] }],
  })
  expect(findNoCallers(buildIndex(graph))).toEqual([])
  graph.entryPoints = []
  expect(findNoCallers(buildIndex(graph))).toEqual([{ node: "a#K", reason: "only-tests", certainty: "unsure" }])
  graph.edges = []
  expect(findNoCallers(buildIndex(graph))).toEqual([{ node: "a#K", reason: "name-only", certainty: "unsure" }])
})
