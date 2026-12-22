// test/core/edges.test.ts
import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { edgeList } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

test("CommonJS: calls, callbacks, references, recursion", () => {
  const g = indexProject(tree({
    "lib.cjs": `function helper(x) { return x }
function unused() {}
const twice = (x) => helper(helper(x))
module.exports = { helper, twice, unused }
`,
    "main.cjs": `const fs = require("node:fs")
const { helper, twice } = require("./lib.cjs")
function run(list) {
  fs.readFileSync("x")
  fetch("http://x")
  return list.map((x) => twice(x)).filter(helper)
}
run([])
require("./lib.cjs").helper(1)
function again(n) { return n ? again(n - 1) : 0 }
obj[name]()
`,
  }))
  expect(edgeList(g)).toEqual([
    "lib.cjs#twice -> lib.cjs#helper call sure",
    "main.cjs#<module> -> lib.cjs#helper call sure",
    "main.cjs#<module> -> main.cjs#run call sure",
    "main.cjs#again -> main.cjs#again call sure",
    "main.cjs#run -> lib.cjs#helper ref sure",
    "main.cjs#run -> lib.cjs#twice call sure",
  ])
  expect(g.edges[0].lines).toEqual([3])
  const run = g.nodes.find((n) => n.id === "main.cjs#run")!
  expect(run.externalCalls).toEqual([{ module: "<global>", name: "fetch", count: 1, lines: [5] }, { module: "node:fs", name: "readFileSync", count: 1, lines: [4] }])
  expect(g.nodes.find((n) => n.id === "main.cjs#<module>")!.dynamicCalls).toBe(1)
  expect(g.stats.dynamicCalls).toBe(1)
  expect(g.stats.unlinkedReferences).toBe(0)
})

test("ES modules, classes, new, JSX", () => {
  const g = indexProject(tree({
    "src/a.ts": "export function base() {}\nexport default function main() { base() }\n",
    "src/index.ts": 'export { base as renamed } from "./a"\nexport { default as main } from "./a"\n',
    "src/use.ts": `import { renamed, main } from "./index"
import * as A from "./a"
export class Svc {
  go() { this.step(); renamed(); A.base(); new Svc() }
  step() { main() }
}
`,
    "src/view.tsx": 'import { Svc } from "./use"\nfunction Row() { return null }\nexport function Table() { new Svc().go(); return <Row/> }\n',
  }))
  expect(edgeList(g)).toEqual([
    "src/a.ts#main -> src/a.ts#base call sure",
    "src/use.ts#Svc.go -> src/a.ts#base call sure",
    "src/use.ts#Svc.go -> src/use.ts#Svc call sure",
    "src/use.ts#Svc.go -> src/use.ts#Svc.step call sure",
    "src/use.ts#Svc.step -> src/a.ts#main call sure",
    "src/view.tsx#Table -> src/use.ts#Svc call sure",
    "src/view.tsx#Table -> src/use.ts#Svc.go call sure",
    "src/view.tsx#Table -> src/view.tsx#Row call sure",
  ])
})

test.each(["js", "ts"])("awaited imports in .%s keep calls separate from loading the module", ext => {
  const lib = "lib." + ext, main = "main." + ext
  const g = indexProject(tree({
    [lib]: "export function run() {}\nexport function other() {}\nexport function unused() {}\nboot()",
    [main]: `export async function start() {
  const { run, other: launch, unused } = await import("./lib.js")
  run()
  launch()
  return run
}
export async function again() {
  const { run: launch } = await import("./lib.js")
  launch()
}`,
  }))
  expect(g.edges.filter(e => e.from === main + "#start")).toEqual([
    { from: main + "#start", to: lib + "#<module>", kind: "import", certainty: "sure", lines: [2] },
    { from: main + "#start", to: lib + "#other", kind: "call", certainty: "sure", lines: [4] },
    { from: main + "#start", to: lib + "#run", kind: "call", certainty: "sure", lines: [3] },
    { from: main + "#start", to: lib + "#run", kind: "ref", certainty: "sure", lines: [5] },
  ])
  expect(g.edges).toContainEqual({ from: main + "#again", to: lib + "#run", kind: "call", certainty: "sure", lines: [9] })
  expect(g.stats.unlinkedReferences).toBe(0)
})

test("an awaited import follows runtime re-exports, including default and literal keys", () => {
  const g = indexProject(tree({
    "lib.ts": "export function read() {}\nexport default function save() {}\nexport function erased() {}",
    "barrel.ts": "export { read as load, default } from './lib.js'\nexport type { erased } from './lib.js'",
    "main.ts": `export async function start() {
  const { ["load"]: get, default: put, erased } = (await import("./barrel.js")) as any
  get()
  put()
  erased()
}`,
  }))
  expect(edgeList(g)).toEqual(["main.ts#start -> lib.ts#read call sure", "main.ts#start -> lib.ts#save call sure"])
})

test("a promise, variable path, computed key, rest or shadowed name cannot stand for a named export", () => {
  const g = indexProject(tree({
    "lib.js": "export function run() {}",
    "main.js": `export function pending() { const { run } = import("./lib.js"); run() }
export async function dynamic(path) { const { run } = await import(path); run() }
export async function computed(key) { const { [key]: run } = await import("./lib.js"); run() }
export async function rest() { const { ...run } = await import("./lib.js"); run() }
export async function shadow() {
  const { run } = await import("./lib.js")
  function inside(run) { run() }
}`,
  }))
  expect(edgeList(g)).toEqual([])
  expect(g.stats.dynamicCalls).toBe(1)
})

test("a destructured package function keeps its original name and a missing import stays unresolved", () => {
  const g = indexProject(tree({
    "main.ts": `export async function save() {
  const { writeFile: write } = await import("node:fs/promises")
  const { run } = await import("./missing.js")
  await write("out", "ok")
  run()
}`,
  }))
  expect(g.nodes.find(n => n.id === "main.ts#save")!.externalCalls).toEqual([
    { module: "node:fs/promises", name: "writeFile", count: 1, lines: [4] },
  ])
  expect(g.stats.unresolvedImports).toEqual([{ file: "main.ts", specifier: "./missing.js", line: 3 }])
  expect(g.stats.unlinkedReferences).toBe(0)
  expect(edgeList(g)).toEqual([])
})

test("wrapper bindings: own node and transparent binding", () => {
  const g = indexProject(tree({
    "src/state.js": "export function mapState(s) { return s }\n",
    "src/ui.jsx": `import { memo } from "react"
import { connect } from "react-redux"
import { mapState } from "./state"
function fmt(x) { return x }
export const Button = memo((props) => fmt(props.label))
function Plain() { return null }
export const Connected = connect(mapState)(Plain)
export const Smart = connect(mapState)((props) => <Button/>)
export function Page() { return <><Button/><Connected/><Smart/></> }
`,
  }))
  expect(edgeList(g)).toEqual([
    "src/ui.jsx#<module> -> src/state.js#mapState ref sure",
    "src/ui.jsx#<module> -> src/ui.jsx#Plain ref sure",
    "src/ui.jsx#Button -> src/ui.jsx#fmt call sure",
    "src/ui.jsx#Page -> src/state.js#mapState call sure",
    "src/ui.jsx#Page -> src/ui.jsx#Button call sure",
    "src/ui.jsx#Page -> src/ui.jsx#Plain call sure",
    "src/ui.jsx#Page -> src/ui.jsx#Smart call sure",
    "src/ui.jsx#Smart -> src/state.js#mapState ref sure",
    "src/ui.jsx#Smart -> src/ui.jsx#Button call sure",
  ])
})

test("inline object literal is folded, returned literal is linked", () => {
  const g = indexProject(tree({ "src/q.js": `import { useQuery } from "lib"
export function fetchUser(id) { return id }
export function useUser(id) { return useQuery({ queryFn: () => fetchUser(id) }) }
export function make() { return { get() { return fetchUser(1) } } }
const s = make()
s.get()
` }))
  expect(edgeList(g)).toEqual([
    "src/q.js#<module> -> src/q.js#make call sure",
    "src/q.js#<module> -> src/q.js#make.get call sure",
    "src/q.js#make.get -> src/q.js#fetchUser call sure",
    "src/q.js#useUser -> src/q.js#fetchUser call sure",
  ])
})

test("a cycle of three functions", () => {
  const g = indexProject(tree({ "c.js": "function a() { b() }\nfunction b() { c() }\nfunction c() { a() }\n" }))
  expect(edgeList(g)).toEqual(["c.js#a -> c.js#b call sure", "c.js#b -> c.js#c call sure", "c.js#c -> c.js#a call sure"])
  expect(g.stats.edges).toEqual({ sure: 3, unsure: 0 })
})

test("export lists are not references; a call of a non-node project value is counted", () => {
  const g = indexProject(tree({ "src/v.js": `function f() {}
export { f }
const wrapped = wrap(42)
wrapped()
export function take(cb) { return cb() }
` }))
  expect(edgeList(g)).toEqual([])
  expect(g.stats.unlinkedReferences).toBe(1)
})

test("calls through type-level and callback-style declarations are not unlinked references", () => {
  const g = indexProject(tree({ "src/t.ts": `interface Props { onChange(v: string): void; onDone: () => void }
type Opts = { log: (m: string) => void }
abstract class Base { abstract run(): void; done?: () => void }
declare function ambient(): void
export function a(props: Props, opts: Opts, b: Base, { onDone }: Props) {
  props.onChange("x"); props.onDone(); opts.log("m"); b.run(); b.done?.(); ambient(); onDone()
  const { onChange } = props
  onChange("y")
}
` }))
  expect(edgeList(g)).toEqual([])
  expect(g.stats.unlinkedReferences).toBe(0)
})

test("unlinked references count only values that come from project code", () => {
  const g = indexProject(tree({ "src/o.jsx": `import { useState, useCallback } from "react"
import * as api from "axios"
import { make } from "./make"
const client = api.create()
const built = make()
const { helper } = built
export function View() {
  const [value, setValue] = useState(0)
  const send = client.post
  const parse = JSON.parse
  setValue(1)
  send("/x")
  parse("{}")
  built()
  helper()
  return null
}
`, "src/make.js": "export function make() { return () => 1 }\n" }))
  expect(edgeList(g)).toEqual(["src/o.jsx#<module> -> src/make.js#make call sure"])
  expect(g.stats.unlinkedReferences).toBe(2)          // built() and helper(): values produced by project code
})

test("a call to a method of an object returned on the spot is an unlinked reference", () => {
  const g = indexProject(tree({ "src/s.ts": "const spot = (() => ({ run() {} }))()\nspot.run()\n" }))
  expect(edgeList(g)).toEqual([])
  expect(g.stats.unlinkedReferences).toBe(1)
})

test("a call to a method of an unnamed class is an unlinked reference", () => {
  const g = indexProject(tree({ "src/c.ts": "const bar = new class { go() {} }()\nbar.go()\n" }))
  expect(edgeList(g)).toEqual([])
  expect(g.stats.unlinkedReferences).toBe(1)
})

test("a call to a method of an object returned by a named function is a link, not a count", () => {
  const g = indexProject(tree({ "src/m.ts": "function make() { return { run2() {} } }\nconst p = make()\np.run2()\n" }))
  expect(edgeList(g)).toContain("src/m.ts#<module> -> src/m.ts#make.run2 call sure")
  expect(g.stats.unlinkedReferences).toBe(0)
})

test("call, apply and bind on a project function", () => {
  const g = indexProject(tree({ "src/b.js": `function helper() {}
function other() {}
export class Timer {
  constructor() { this.tick = this.tick.bind(this) }
  tick() {}
  start() { setInterval(this.tick.bind(this), 10) }
}
export function run(list) {
  helper.call(null)
  helper.apply(null, [])
  list.forEach(other.bind(null))
}
` }))
  expect(edgeList(g)).toEqual([
    "src/b.js#Timer -> src/b.js#Timer.tick ref sure",
    "src/b.js#Timer.start -> src/b.js#Timer.tick ref sure",
    "src/b.js#run -> src/b.js#helper call sure",
    "src/b.js#run -> src/b.js#other ref sure",
  ])
})

test("global functions declared by installed type packages are external calls", () => {
  const g = indexProject(tree({
    "tsconfig.json": "{}",
    "node_modules/@types/node/index.d.ts": "declare function setTimeout(cb: () => void, ms?: number): number\ndeclare function fetch(url: string): Promise<unknown>\n",
    "src/a.ts": 'export function run() { setTimeout(() => {}, 1); fetch("u"); parseInt("1") }\n',
  }))
  expect(g.nodes.find((n) => n.id === "src/a.ts#run")!.externalCalls).toEqual([
    { module: "<global>", name: "fetch", count: 1, lines: [1] }, { module: "<global>", name: "parseInt", count: 1, lines: [1] },
    { module: "<global>", name: "setTimeout", count: 1, lines: [1] },
  ])
})

test("a value taken from a property is followed to the function", () => {
  const g = indexProject(tree({
    "lib.cjs": "function find() {}\nfunction list() {}\nmodule.exports = { find, list }\n",
    "use.cjs": 'const lib = require("./lib.cjs")\nconst find = lib.find\nfunction run() { find() }\nmodule.exports = { list: lib.list, run }\n',
    "main.cjs": 'const use = require("./use.cjs")\nuse.list()\n',
  }))
  expect(edgeList(g)).toEqual([
    "main.cjs#<module> -> lib.cjs#list call sure",
    "use.cjs#<module> -> lib.cjs#find ref sure",
    "use.cjs#run -> lib.cjs#find call sure",
  ])
  expect(g.stats.unlinkedReferences).toBe(0)
})

test("a declaration file beside a JavaScript file does not hide it from imports and calls", () => {
  const g = indexProject(tree({
    "main.js": 'import { helper } from "./lib"\nexport function run() { helper() }\n',
    "lib.js": "export function helper() {}\nhelper()\n",
    "lib.d.ts": "export function helper(): void\n",
  }))
  expect(edgeList(g)).toEqual([
    "lib.js#<module> -> lib.js#helper call sure",
    "main.js#<module> -> lib.js#<module> import sure",
    "main.js#run -> lib.js#helper call sure",
  ])
  expect(g.entryPoints.map((e) => e.id)).not.toContain("script:lib.js")
})

test("a declaration file beside a CommonJS file does not hide it from require and calls", () => {
  const g = indexProject(tree({
    "main.cjs": 'const { helper } = require("./lib.cjs")\nfunction run() { helper() }\nmodule.exports = { run }\n',
    "lib.cjs": "function helper() {}\nhelper()\nmodule.exports = { helper }\n",
    "lib.d.cts": "export function helper(): void\n",
  }))
  expect(edgeList(g)).toEqual([
    "lib.cjs#<module> -> lib.cjs#helper call sure",
    "main.cjs#<module> -> lib.cjs#<module> import sure",
    "main.cjs#run -> lib.cjs#helper call sure",
  ])
  expect(g.entryPoints.map((e) => e.id)).not.toContain("script:lib.cjs")
})

test("a declaration file without a JavaScript twin still gives its types", () => {
  const g = indexProject(tree({
    "types.d.ts": "export interface Store { save(): void }\n",
    "db.ts": 'import type { Store } from "./types"\nexport class Db implements Store { save() {} }\n',
    "use.ts": 'import type { Store } from "./types"\nimport { x } from "./x"\nexport function use(s: Store) { s.save(); x() }\n',
    "x.ts": "export function x() {}\n",
  }))
  expect(edgeList(g)).toEqual([
    "use.ts#use -> db.ts#Db.save call unsure dispatch",
    "use.ts#use -> x.ts#x call sure",
  ])
  expect(g.stats.unresolvedImports).toEqual([])
  expect(g.stats.unresolvedMemberCalls).toBe(0)
})

test("external call names, dynamic calls and the member counter", () => {
  const g = indexProject(tree({ "src/x.js": `import fs from "node:fs"
import * as path from "node:path"
import { memo, useState as useS } from "react"
const express = require("express")
const { promises } = require("fs")
const mod = "./plugin.js"
export function run(obj, key) {
  fs.readFileSync("a")
  fs.promises.readFile("a")
  promises.readFile("a")
  path.join("a", "b")
  memo(null)
  useS(0)
  express()
  express.Router()
  require("express").static("p")
  parseInt("1")
  new Map()
  eval("1")
  require(mod)
  import(mod)
  new Function("return 1")
  obj[key]()
  obj.missing()
}
` }))
  const run = g.nodes.find((n) => n.id === "src/x.js#run")!
  expect(run.externalCalls).toEqual([
    { module: "<global>", name: "Map", count: 1, lines: [18] },
    { module: "<global>", name: "parseInt", count: 1, lines: [17] },
    { module: "express", name: "Router", count: 1, lines: [15] },
    { module: "express", name: "default", count: 1, lines: [14] },
    { module: "express", name: "static", count: 1, lines: [16] },
    { module: "fs", name: "promises.readFile", count: 1, lines: [10] },
    { module: "node:fs", name: "promises.readFile", count: 1, lines: [9] },
    { module: "node:fs", name: "readFileSync", count: 1, lines: [8] },
    { module: "node:path", name: "join", count: 1, lines: [11] },
    { module: "react", name: "memo", count: 1, lines: [12] },
    { module: "react", name: "useState", count: 1, lines: [13] },
  ])
  expect(run.dynamicCalls).toBe(5)
  expect(g.stats.dynamicCalls).toBe(5)
  expect(g.stats.unresolvedMemberCalls).toBe(1)       // obj.missing()
  expect(edgeList(g)).toEqual([])
})
