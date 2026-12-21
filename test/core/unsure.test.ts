// test/core/unsure.test.ts
import { expect, test } from "vitest"
import { blastRadius } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { collectImports } from "../../src/core/indexer/imports.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { createProgramBundle } from "../../src/core/indexer/program.js"
import { readProjectConfig } from "../../src/core/indexer/projectConfig.js"
import { scanProject } from "../../src/core/indexer/scan.js"
import type { Graph } from "../../src/core/model.js"
import { diskView } from "../../src/core/view/disk.js"
import { edgeList } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

test("import edge only to a module that runs code on load", () => {
  const g = indexProject(tree({
    "boot.cjs": 'const { init } = require("./setup.cjs")\nconst { K } = require("./consts.cjs")\n',
    "setup.cjs": "function init() {}\nfunction prepare() {}\nprepare()\nmodule.exports = { init }\n",
    "consts.cjs": 'const path = require("node:path")\nmodule.exports = { K: 1 }\n',
  }))
  expect(edgeList(g)).toEqual([
    "boot.cjs#<module> -> setup.cjs#<module> import sure",
    "setup.cjs#<module> -> setup.cjs#prepare call sure",
  ])
  expect(g.edges[0].lines).toEqual([1])
})

const throughBridge = (bridge: string, boot = "function start() {}\nstart()\n") => indexProject(tree({
  "boot.js": boot,
  "bridge.js": bridge,
  "bin/main.js": 'import "../bridge.js"\n',
}))
const entriesOfStart = (g: Graph) => blastRadius(buildIndex(g), ["boot.js#start"]).entryPoints.map((e) => e.id)

test("a file that only imports passes on the code its imports run", () => {
  const g = throughBridge('import "./boot.js"\n')
  expect(edgeList(g)).toEqual([
    "bin/main.js#<module> -> bridge.js#<module> import sure",
    "boot.js#<module> -> boot.js#start call sure",
    "bridge.js#<module> -> boot.js#<module> import sure",
  ])
  expect(entriesOfStart(g)).toContain("script:bin/main.js")
})

test("a file that only re-exports passes on the code its imports run", () => {
  const g = throughBridge('export * from "./boot.js"\n')
  expect(edgeList(g)).toEqual([
    "bin/main.js#<module> -> bridge.js#<module> import sure",
    "boot.js#<module> -> boot.js#start call sure",
    "bridge.js#<module> -> boot.js#<module> import sure",
  ])
  expect(entriesOfStart(g)).toContain("script:bin/main.js")
})

test("the code an import runs is passed on through a cycle of imports", () => {
  const g = throughBridge('import "./boot.js"\n', 'import "./bridge.js"\nfunction start() {}\nstart()\n')
  expect(edgeList(g)).toEqual([
    "bin/main.js#<module> -> bridge.js#<module> import sure",
    "boot.js#<module> -> boot.js#start call sure",
    "boot.js#<module> -> bridge.js#<module> import sure",
    "bridge.js#<module> -> boot.js#<module> import sure",
  ])
  expect(entriesOfStart(g)).toContain("script:bin/main.js")
})

test("a type-only import passes on no code", () => {
  const g = indexProject(tree({
    "boot.ts": "export type Cfg = { a: number }\nfunction start() {}\nstart()\n",
    "bridge.ts": 'import type { Cfg } from "./boot"\nexport const K: Cfg = { a: 1 }\n',
    "main.ts": 'import { K } from "./bridge"\nexport function use() { return K }\n',
  }))
  expect(edgeList(g).filter((e) => e.includes(" import "))).toEqual([])
})

test("a load inside a function passes on no code", () => {
  const g = indexProject(tree({
    "boot.js": "function start() {}\nstart()\n",
    "bridge.js": 'function later() { return require("./boot.js") }\nmodule.exports = { later }\n',
    "bin/main.js": 'require("../bridge.js")\n',
  }))
  expect(edgeList(g)).toEqual([
    "boot.js#<module> -> boot.js#start call sure",
    "bridge.js#later -> boot.js#<module> import sure",
  ])
})

test("a require at the top level passes on the code its file runs", () => {
  const g = indexProject(tree({
    "boot.js": "function start() {}\nstart()\n",
    "bridge.js": 'module.exports = require("./boot.js")\n',
    "bin/main.js": 'require("../bridge.js")\n',
  }))
  expect(edgeList(g)).toContain("bin/main.js#<module> -> bridge.js#<module> import sure")
  expect(entriesOfStart(g)).toContain("script:bin/main.js")
})

test("a file is not a script because of the code its imports run", () => {
  const g = indexProject(tree({
    "index.js": 'export * from "./x.js"\n',
    "x.js": "function go() {}\ngo()\n",
  }))
  expect(g.entryPoints.map((e) => e.id)).not.toContain("script:index.js")
})

test("name match, built-in names, too many candidates", () => {
  const g = indexProject(tree({
    "svc.js": `export const bridge = { embed(t) { return t }, find(x) { return x } }
export class A { run() {} }
export class B { run() {} }
export class C1 { go() {} }
export class C2 { go() {} }
export class C3 { go() {} }
export class C4 { go() {} }
export class C5 { go() {} }
export class C6 { go() {} }
`,
    "other.cjs": "function embed() {}\nmodule.exports = { embed }\n",
    "use.js": `export function ask(b, list, x) {
  b.embed("q")
  b.find(1)
  x.run()
  x.go()
  list.push(1)
  x.nothing()
}
`,
  }))
  expect(edgeList(g)).toEqual([
    "use.js#ask -> svc.js#A.run call unsure name-match",
    "use.js#ask -> svc.js#B.run call unsure name-match",
    "use.js#ask -> svc.js#bridge.embed call unsure name-match",
  ])
  expect(g.unresolved).toEqual([
    { name: "find", reason: "builtin-name", candidates: ["svc.js#bridge.find"], sites: [{ from: "use.js#ask", line: 3 }] },
    { name: "go", reason: "too-many-candidates",
      candidates: ["svc.js#C1.go", "svc.js#C2.go", "svc.js#C3.go", "svc.js#C4.go", "svc.js#C5.go", "svc.js#C6.go"],
      sites: [{ from: "use.js#ask", line: 5 }] },
  ])
  expect(g.stats.unresolvedMemberCalls).toBe(4)       // find, go, push, nothing
  expect(g.stats.edges).toEqual({ sure: 0, unsure: 3 })
})

test("dispatch through interface, abstract class and overrides", () => {
  const g = indexProject(tree({ "repo.ts": `export interface Repo { save(): void }
export class PgRepo implements Repo { save() {} }
export class MemRepo implements Repo { save() {} }
export abstract class Shape { abstract area(): number }
export class Sq extends Shape { area() { return 1 } }
export class Base { run() {} }
export class Child extends Base { override run() {} }
export class GrandChild extends Child { override run() {} }
export function go(r: Repo, s: Shape, b: Base) { r.save(); s.area(); b.run() }
` }))
  // the list also holds the three `ref` links of the `extends` clauses
  expect(edgeList(g)).toEqual([
    "repo.ts#Child -> repo.ts#Base ref sure",
    "repo.ts#GrandChild -> repo.ts#Child ref sure",
    "repo.ts#Sq -> repo.ts#Shape ref sure",
    "repo.ts#go -> repo.ts#Base.run call sure",
    "repo.ts#go -> repo.ts#Child.run call unsure dispatch",
    "repo.ts#go -> repo.ts#GrandChild.run call unsure dispatch",
    "repo.ts#go -> repo.ts#MemRepo.save call unsure dispatch",
    "repo.ts#go -> repo.ts#PgRepo.save call unsure dispatch",
    "repo.ts#go -> repo.ts#Sq.area call unsure dispatch",
  ])
})

test("unresolved imports: relative and alias-like, not packages", () => {
  const g = indexProject(tree({ "a.js": 'import { x } from "./missing"\nimport y from "@/lib/y"\nimport z from "~/z"\nimport react from "react"\n' }))
  expect(g.stats.unresolvedImports).toEqual([
    { file: "a.js", specifier: "./missing", line: 1 }, { file: "a.js", specifier: "@/lib/y", line: 2 }, { file: "a.js", specifier: "~/z", line: 3 },
  ])
})

test("alias from tsconfig paths resolves", () => {
  const g = indexProject(tree({
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
    "src/lib/y.ts": "export function y() {}\n",
    "src/a.ts": 'import { y } from "@/lib/y"\nexport function a() { y() }\n',
  }))
  expect(g.stats.unresolvedImports).toEqual([])
  expect(edgeList(g)).toEqual(["src/a.ts#a -> src/lib/y.ts#y call sure"])
})

test("a root config that leaves the language version unset keeps built-in calls built-in", () => {
  const sources = {
    "src/store.ts": "export class Store {\n  find(id: string) { return id }\n  get(k: string) { return k }\n  then(f: () => void) { f() }\n}\n",
    "src/use.tsx": [
      'import { Store } from "./store"',
      'import { helper } from "@/lib/helper"',
      "export function run(items: number[], m: Map<string, number>) {",
      "  items.find((x) => x > 1)",
      '  m.get("a")',
      "  const p = Promise.resolve(1)",
      "  p.then(() => {})",
      "  helper()",
      "  return [1, 2].includes(2)",
      "}",
      'export function real(s: Store) { return s.find("x") }',
      "export function View() { return <div onClick={() => run([], new Map())} /> }",
      "",
    ].join("\n"),
    "src/lib/helper.ts": "export function helper() {}\n",
  }
  const app = '{ "compilerOptions": { "target": "ES2020", "lib": ["ES2020", "DOM"], "module": "ESNext", "moduleResolution": "bundler", "jsx": "react-jsx", "baseUrl": ".", "paths": { "@/*": ["src/*"] } }, "include": ["src"] }'
  const variants: Record<string, Record<string, string>> = {
    "no config": {},
    "solution-style root": { "tsconfig.json": '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }', "tsconfig.app.json": app },
    "empty config": { "tsconfig.json": "{}" },
    "only paths": { "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }' },
    "syntax error": { "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } }' },
  }
  for (const [name, extra] of Object.entries(variants)) {
    const g = indexProject(tree({ ...sources, ...extra }))
    const links = edgeList(g)
    expect(links.filter((l) => l.includes(" unsure")), name).toEqual([])
    expect(links, name).toContain("src/use.tsx#real -> src/store.ts#Store.find call sure")
    if (name === "only paths") {
      expect(links, name).toContain("src/use.tsx#run -> src/lib/helper.ts#helper call sure")
      expect(g.stats.unresolvedImports, name).toEqual([])
    } else {
      expect(g.stats.unresolvedImports, name).toEqual([{ file: "src/use.tsx", specifier: "@/lib/helper", line: 2 }])
    }
  }
})

const typeOnlyTree = {
  "server.ts": "export type Api = { a: number }\nstart()\nfunction start() {}\n",
  "client.ts": 'import type { Api } from "./server"\nexport function use(x: Api) { return x }\n',
  "other.ts": 'import "./server"\n',
}

test("a type-only import gives no import edge", () => {
  const g = indexProject(tree(typeOnlyTree))
  expect(edgeList(g)).toEqual([
    "other.ts#<module> -> server.ts#<module> import sure",
    "server.ts#<module> -> server.ts#start call sure",
  ])
})

test("collectImports marks type-only links", () => {
  const view = diskView(tree(typeOnlyTree))
  const { files } = scanProject(view, readProjectConfig(view))
  const { links, unresolved } = collectImports(createProgramBundle(view, files), files)
  expect(links).toEqual([
    { from: "client.ts", to: "server.ts", line: 1, typeOnly: true },
    { from: "other.ts", to: "server.ts", line: 1 },
  ])
  expect("typeOnly" in links[1]).toBe(false)
  expect(unresolved).toEqual([])
})

test("imports of files that are not sources are not unresolved imports", () => {
  const g = indexProject(tree({
    "src/a.jsx": 'import "./a.css"\nimport logo from "./logo.svg"\nimport data from "./data.json"\nimport gone from "./gone.css"\nimport icon from "@/assets/icon.svg"\nimport svc from "./user.service"\n',
    "src/a.css": "", "src/logo.svg": "<svg/>", "src/data.json": "{}",
  }))
  expect(g.stats.unresolvedImports).toEqual([
    { file: "src/a.jsx", specifier: "./gone.css", line: 4 }, { file: "src/a.jsx", specifier: "./user.service", line: 6 },
  ])
})

test("calls through an import that was not found give nothing", () => {
  const g = indexProject(tree({
    "svc.js": "export const tools = { ping() {}, pong() {} }\n",
    "a.js": 'import y from "@/lib/y"\nimport z from "#internal/z"\nimport m from "./missing"\nimport pkg from "@scope/pkg"\nexport function run(x) { y(); y.pong(); z.go(); m.pong(); pkg.go(); x.ping(); const made = y(); made() }\n',
  }))
  const run = g.nodes.find((n) => n.id === "a.js#run")!
  expect(run.externalCalls).toEqual([{ module: "@scope/pkg", name: "go", count: 1, lines: [5] }])
  expect(edgeList(g)).toEqual(["a.js#run -> svc.js#tools.ping call unsure name-match"])      // only x.ping()
  expect(g.stats.unresolvedMemberCalls).toBe(0)
  expect(g.stats.unlinkedReferences).toBe(0)
  expect(g.stats.unresolvedImports).toEqual([
    { file: "a.js", specifier: "#internal/z", line: 2 }, { file: "a.js", specifier: "./missing", line: 3 }, { file: "a.js", specifier: "@/lib/y", line: 1 },
  ])
})

test("an alias-like import that resolves outside the project stays a package", () => {
  const g = indexProject(tree({
    "package.json": '{ "imports": { "#dep": "ext-lib" } }',
    "tsconfig.json": '{ "compilerOptions": { "module": "preserve", "moduleResolution": "bundler", "paths": { "@shim/*": ["node_modules/ext-lib/*"] } } }',
    "node_modules/ext-lib/package.json": '{ "name": "ext-lib", "types": "index.d.ts" }',
    "node_modules/ext-lib/index.d.ts": "export declare function go(): void\n",
    "svc.js": "export const tools = { ping() {} }\n",
    "a.js": 'import * as dep from "#dep"\nimport * as shim from "@shim/index"\nexport function run() { dep.go(); dep.ping(); shim.ping() }\n',
  }))
  expect(g.nodes.find((n) => n.id === "a.js#run")!.externalCalls).toEqual([
    { module: "#dep", name: "go", count: 1, lines: [3] }, { module: "#dep", name: "ping", count: 1, lines: [3] }, { module: "@shim/index", name: "ping", count: 1, lines: [3] },
  ])
  expect(edgeList(g)).toEqual([])
  expect(g.stats.unresolvedMemberCalls).toBe(0)
  expect(g.stats.unresolvedImports).toEqual([])
})

test("export lists, exports assignments, accessors and constructors are not name-match candidates", () => {
  const g = indexProject(tree({
    "m.cjs": "exports.alpha = function () {}\nmodule.exports.beta = () => {}\n",
    "n.js": "export default { gamma() {} }\nexport class K { constructor() {} get delta() { return 1 } }\n",
    "use.js": "export function go(x) { x.alpha(); x.beta(); x.gamma(); x.delta(); x.constructor() }\n",
  }))
  expect(edgeList(g)).toEqual([])
  expect(g.unresolved).toEqual([])
  expect(g.stats.unresolvedMemberCalls).toBe(5)
})

test("dispatch: property signatures and indirect heritage are followed; super and static calls have none", () => {
  const g = indexProject(tree({ "d.ts": `export interface Handler { handle: (x: number) => void }
export interface Named extends Handler { name: string }
export class Impl implements Named { name = "i"; handle(x: number) {} }
export class Base { run() {} static make() {} }
export class Child extends Base { override run() { super.run() } static override make() {} }
export function go(h: Handler) { h.handle(1); Base.make() }
` }))
  expect(edgeList(g)).toEqual([
    "d.ts#Child -> d.ts#Base ref sure",
    "d.ts#Child.run -> d.ts#Base.run call sure",
    "d.ts#go -> d.ts#Base.make call sure",
    "d.ts#go -> d.ts#Impl.handle call unsure dispatch",
  ])
})

test("every import form links files; lines are merged; a self-import gives nothing", () => {
  const g = indexProject(tree({
    "boot.js": "start()\nfunction start() {}\n",
    "a.ts": 'export * from "./boot.js"\nimport b = require("./boot.js")\nexport function lazy() { return import("./boot.js") }\nimport "./a"\n',
  }))
  expect(edgeList(g)).toEqual([
    "a.ts#<module> -> boot.js#<module> import sure",
    "a.ts#lazy -> boot.js#<module> import sure",
    "boot.js#<module> -> boot.js#start call sure",
  ])
  expect(g.edges[0].lines).toEqual([1, 2])
  expect(g.edges[1].lines).toEqual([3])
})

test("dispatch wins over name match on the same edge; a function assigned to a property is a candidate", () => {
  const g = indexProject(tree({ "w.ts": `export interface Job { run(): void }
export class Nightly implements Job { run() {} }
export const registry: Record<string, unknown> = {}
registry.flush = function () {}
export function go(job: Job, anything: any) { job.run(); anything.run(); anything.flush() }
` }))
  expect(edgeList(g)).toEqual([
    "w.ts#go -> w.ts#Nightly.run call unsure dispatch",
    "w.ts#go -> w.ts#registry.flush call unsure name-match",
  ])
  expect(g.edges[0].lines).toEqual([5])
})
