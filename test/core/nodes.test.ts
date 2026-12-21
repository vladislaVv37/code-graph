// test/core/nodes.test.ts
import ts from "typescript"
import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { collectNodes } from "../../src/core/indexer/nodes.js"
import { createProgramBundle } from "../../src/core/indexer/program.js"
import { readProjectConfig } from "../../src/core/indexer/projectConfig.js"
import { scanProject } from "../../src/core/indexer/scan.js"
import type { Graph } from "../../src/core/model.js"
import { diskView } from "../../src/core/view/disk.js"
import { edgeList } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const SHAPES = `/** Площадь круга. Вторая фраза. */
export function area(r) { return square(r) * 3.14 }
function square(x) { return x * x }
// кубик
const cube = (x) => x * x * x
export const tools = {
  double(x) { return x * 2 },
  half: (x) => x / 2,
  nested: { deep() {} },
}
export class Circle {
  handle = () => {}
  constructor(r) { this.r = r }
  get diameter() { return this.r * 2 }
  static unit() { return new Circle(1) }
  grow() { function step() {} return step() }
}
export function make() { return { get() { return 1 } } }
[1, 2].map((n) => n + 1)
run({ onDone: () => {} })
`
const WRAP = `import { memo, forwardRef } from "react"
import { connect } from "react-redux"
import { mapState } from "./state"
export const Button = memo((props) => null)
export const Field = memo(forwardRef((props, ref) => null))
export const Connected = connect(mapState)(Plain)
export const Smart = connect(mapState)((props) => null)
function Plain() { return null }
const server = app.listen(3000, () => {})
const total = items.reduce((a, b) => a + b, 0)
export default memo(() => null)
`
const node = (g: Graph, name: string) => g.nodes.find((n) => n.name === name)!

test("names, kinds, parents", () => {
  const g = indexProject(tree({ "src/shapes.js": SHAPES }))
  expect(g.nodes.map((n) => n.name)).toEqual(["<module>", "area", "square", "cube", "tools.double", "tools.half",
    "tools.nested.deep", "Circle", "Circle.handle", "Circle.diameter", "Circle.unit", "Circle.grow", "Circle.grow.step",
    "make", "make.get"])
  expect(node(g, "area")).toMatchObject({ id: "src/shapes.js#area", kind: "function", exported: true, startLine: 2, endLine: 2 })
  expect(node(g, "Circle").kind).toBe("class")
  expect(["Circle.handle", "Circle.diameter", "Circle.unit", "Circle.grow"].map((n) => node(g, n).kind)).toEqual(Array(4).fill("method"))
  expect(node(g, "<module>").kind).toBe("module")
  expect(node(g, "Circle.grow.step").parent).toBe("src/shapes.js#Circle.grow")
  expect(node(g, "Circle.grow").parent).toBe("src/shapes.js#Circle")
  expect(node(g, "make.get").parent).toBe("src/shapes.js#make")
  expect(node(g, "area").parent).toBeUndefined()
  expect(node(g, "square").exported).toBe(false)
})

test("signature and doc", () => {
  const g = indexProject(tree({ "src/shapes.js": SHAPES }))
  expect(node(g, "area")).toMatchObject({ signature: "area(r)", doc: "Площадь круга." })
  expect(node(g, "cube")).toMatchObject({ signature: "cube(x)", doc: "кубик" })
  expect(node(g, "square").doc).toBeUndefined()
  expect(node(g, "Circle.diameter").signature).toBe("get diameter()")
  expect(node(g, "Circle.unit").signature).toBe("static unit()")
  expect(node(g, "Circle").signature).toBe("class Circle")
})

test("wrapper bindings", () => {
  const names = indexProject(tree({ "src/wrap.jsx": WRAP, "src/state.js": "export function mapState(s) { return s }\n" }))
    .nodes.filter((n) => n.file === "src/wrap.jsx").map((n) => n.name)
  expect(names).toEqual(["<module>", "Button", "Field", "Smart", "Plain", "default"])
})

test("a typed binding that cannot be called is not a wrapper node", () => {
  const g = indexProject(tree({
    "src/lib.ts": "export function compute(fn: () => number): number { return fn() }\nexport function wrapFn<T>(fn: T): T { return fn }\n",
    "src/typed.ts": 'import { compute, wrapFn } from "./lib"\nexport const value = compute(() => 1)\nexport const handler = wrapFn(() => 1)\n',
  }))
  expect(g.nodes.filter((n) => n.file === "src/typed.ts").map((n) => n.name)).toEqual(["<module>", "handler"])
})

// The types of an installed package say what its wrapper returns. A union with a member that can be called, or a
// class, is something to render or to construct (React's `ComponentType`, `ComponentClass`); a plain value is not.
// Each wrapper that is given a function by name has a function of its own, so that each rule shows in a link of its own.
const HOC_TYPES = `export type FC<P> = (props: P) => unknown
export interface CC<P> { new (props: P): { render(): unknown } }
export type ComponentType<P> = CC<P> | FC<P>
export function withUnion<P>(c: ComponentType<P>): ComponentType<P>
export function withClass<P>(c: ComponentType<P>): CC<P>
export function dynamic<P>(load: () => Promise<ComponentType<P>>): ComponentType<P>
export function lazyClass<P>(load: () => Promise<ComponentType<P>>): CC<P>
export function compute(fn: () => number): number | string
export function countOf<P>(c: ComponentType<P>): number
`
const HOC_USE = `import { withUnion, withClass, dynamic, lazyClass, compute, countOf } from "hoc"
function Inner(props: {}) { return null }
function ForUnion(props: {}) { return null }
function ForClass(props: {}) { return null }
function ForCount(props: {}) { return null }
export const ViaUnion = withUnion(ForUnion)
export const ViaClass = withClass(ForClass)
export const Lazy = dynamic(async () => Inner)
export const LazyClass = lazyClass(async () => Inner)
export const value = compute(() => 1)
export const Count = countOf(ForCount)
`
const HOC_PAGE = `import { ViaUnion, ViaClass, Lazy, LazyClass, Count } from "./a"
export function Page() { return [<ViaUnion />, <ViaClass />, <Lazy />, <LazyClass />, <Count />] }
`

test("a typed wrapper that returns a union with a callable member, or a class, is a wrapper", () => {
  const g = indexProject(tree({
    "node_modules/hoc/package.json": '{ "name": "hoc", "version": "1.0.0", "types": "index.d.ts" }\n',
    "node_modules/hoc/index.d.ts": HOC_TYPES,
    "src/a.tsx": HOC_USE,
    "src/b.tsx": HOC_PAGE,
  }))
  expect(g.nodes.filter((n) => n.file === "src/a.tsx").map((n) => n.name))
    .toEqual(["<module>", "Inner", "ForUnion", "ForClass", "ForCount", "Lazy", "LazyClass"])
  // `countOf` returns a number: `Count` is a plain value, and rendering it gives no link to `ForCount`
  expect(edgeList(g).filter((e) => e.startsWith("src/b.tsx#Page"))).toEqual([
    "src/b.tsx#Page -> src/a.tsx#ForClass call sure",
    "src/b.tsx#Page -> src/a.tsx#ForUnion call sure",
    "src/b.tsx#Page -> src/a.tsx#Lazy call sure",
    "src/b.tsx#Page -> src/a.tsx#LazyClass call sure",
  ])
})

test("without the types of the package the same wrappers are found, and a plain value is taken for a wrapper too", () => {
  const g = indexProject(tree({ "src/a.tsx": HOC_USE, "src/b.tsx": HOC_PAGE }))
  // without types nothing says that `compute` and `countOf` return plain values: `value` is taken for a wrapped
  // function and `Count` for a wrapper of `ForCount`
  expect(g.nodes.filter((n) => n.file === "src/a.tsx").map((n) => n.name))
    .toEqual(["<module>", "Inner", "ForUnion", "ForClass", "ForCount", "Lazy", "LazyClass", "value"])
  expect(edgeList(g).filter((e) => e.startsWith("src/b.tsx#Page"))).toEqual([
    "src/b.tsx#Page -> src/a.tsx#ForClass call sure",
    "src/b.tsx#Page -> src/a.tsx#ForCount call sure",
    "src/b.tsx#Page -> src/a.tsx#ForUnion call sure",
    "src/b.tsx#Page -> src/a.tsx#Lazy call sure",
    "src/b.tsx#Page -> src/a.tsx#LazyClass call sure",
  ])
})

test("CommonJS wrapper is exported", () => {
  const g = indexProject(tree({ "ctrl.cjs": 'const wrap = require("express-async-handler")\nexports.list = wrap(async (req, res) => {})\n' }))
  expect(node(g, "list")).toMatchObject({ id: "ctrl.cjs#list", exported: true })
})

test("duplicate names get suffixes", () => {
  const g = indexProject(tree({ "d.cjs": "function dup() { return 1 }\nfunction dup() { return 2 }\n" }))
  expect(g.nodes.map((n) => n.id)).toEqual(["d.cjs#<module>", "d.cjs#dup", "d.cjs#dup~2"])
})

test("node hash ignores line endings and nested nodes", () => {
  const src = "function outer() {\n  function inner() { return 1 }\n  return inner()\n}\n"
  const a = indexProject(tree({ "x.js": src }))
  const b = indexProject(tree({ "x.js": src.replaceAll("\n", "\r\n") }))
  const c = indexProject(tree({ "x.js": src.replace("return 1", "return 2") }))
  expect(node(b, "outer").hash).toBe(node(a, "outer").hash)
  expect(node(b, "outer.inner").hash).toBe(node(a, "outer.inner").hash)
  expect(node(c, "outer").hash).toBe(node(a, "outer").hash)
  expect(node(c, "outer.inner").hash).not.toBe(node(a, "outer.inner").hash)
  expect(node(b, "outer.inner")).toMatchObject({ startLine: 2, endLine: 2 })
})

test("a half-written file does not break indexing", () => {
  const g = indexProject(tree({ "bad.js": "function ok() {}\nfunction broken( {\n", "good.js": "function fine() {}\n" }))
  expect(g.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["bad.js#ok", "good.js#fine"]))
})

test("graph envelope", () => {
  const g = indexProject(tree({ "a.js": "function f() {}\n" }))
  expect(g).toMatchObject({ schemaVersion: 3, tool: { name: "codegraph", typescript: "5.9.3" }, edges: [], entryPoints: [], unresolved: [] })
  expect(g.root).not.toContain("\\")
  expect(g.files).toEqual([expect.objectContaining({ path: "a.js", lang: "js", lines: 1, isTest: false })])
  expect(g.stats).toMatchObject({ files: 1, skippedFiles: 0, nodes: 2 })
})

test("doc and signature do not depend on line endings", () => {
  const src = "// Считает сумму. Вторая фраза.\nfunction sum(a,\n  b) { return a + b }\n/** Делит. */\nfunction div(a, b) { return a / b }\n"
  const a = indexProject(tree({ "x.js": src }))
  const b = indexProject(tree({ "x.js": src.replaceAll("\n", "\r\n") }))
  expect(node(a, "sum")).toMatchObject({ doc: "Считает сумму.", signature: "sum(a, b)" })
  expect(node(a, "div").doc).toBe("Делит.")
  for (const name of ["sum", "div"]) {
    expect(node(b, name).doc).toBe(node(a, name).doc)
    expect(node(b, name).signature).toBe(node(a, name).signature)
  }
})

test("claimAnonymous turns a callback into a node", () => {
  const root = tree({ "app.js": 'register("job", () => { work() })\nfunction work() {}\n' })
  const view = diskView(root)
  const files = scanProject(view, readProjectConfig(view)).files
  const bundle = createProgramBundle(view, files)
  const table = collectNodes(bundle, files)
  let fn: ts.ArrowFunction | undefined
  const visit = (n: ts.Node): void => { if (ts.isArrowFunction(n)) fn = n; else ts.forEachChild(n, visit) }
  visit(bundle.sourceFile("app.js"))
  const claimed = table.claimAnonymous(fn!, "<job>")
  expect(claimed).toMatchObject({ id: "app.js#<job>", name: "<job>", kind: "function", parent: "app.js#<module>", startLine: 1, endLine: 1 })
  expect(table.claimAnonymous(fn!, "<job>")).toBe(claimed)
  expect(table.enclosing(fn!.body)).toBe(claimed)
  expect(table.nodes.map((n) => n.id)).toEqual(["app.js#<module>", "app.js#<job>", "app.js#work"])
})

test("functions nested in a claimed callback take its name and become its children", () => {
  const root = tree({ "app.js": [
    'register("a", () => {',
    "  function helper() { function inner() {} }",
    "  const fmt = (x) => x",
    "})",
    "function helper() {}",
    "",
  ].join("\n") })
  const view = diskView(root)
  const files = scanProject(view, readProjectConfig(view)).files
  const bundle = createProgramBundle(view, files)
  const table = collectNodes(bundle, files)
  expect(table.nodes.map((n) => n.id)).toEqual(["app.js#<module>", "app.js#helper", "app.js#helper.inner", "app.js#fmt", "app.js#helper~2"])
  let fn: ts.ArrowFunction | undefined
  const visit = (n: ts.Node): void => { if (!fn && ts.isArrowFunction(n)) fn = n; else ts.forEachChild(n, visit) }
  visit(bundle.sourceFile("app.js"))
  const top = table.nodes[4]
  const claimed = table.claimAnonymous(fn!, "<A>")
  expect(claimed.id).toBe("app.js#<A>")
  expect(table.nodes.map((n) => [n.id, n.parent])).toEqual([
    ["app.js#<module>", undefined],
    ["app.js#<A>", "app.js#<module>"],
    ["app.js#<A>.helper", "app.js#<A>"],
    ["app.js#<A>.helper.inner", "app.js#<A>.helper"],
    ["app.js#<A>.fmt", "app.js#<A>"],
    ["app.js#helper~2", undefined],
  ])
  expect(table.nodes[5]).toBe(top)
})

test("a claimed callback inside another claimed callback keeps its name whatever the claim order", () => {
  const src = 'register("o", () => { register("i", () => { function leaf() {} }) })\n'
  const claimBoth = (order: "outer-first" | "inner-first") => {
    const root = tree({ "app.js": src })
    const view = diskView(root)
    const files = scanProject(view, readProjectConfig(view)).files
    const bundle = createProgramBundle(view, files)
    const table = collectNodes(bundle, files)
    const arrows: ts.ArrowFunction[] = []
    const visit = (n: ts.Node): void => { if (ts.isArrowFunction(n)) arrows.push(n); ts.forEachChild(n, visit) }
    visit(bundle.sourceFile("app.js"))
    const [outer, inner] = arrows
    if (order === "outer-first") { table.claimAnonymous(outer, "<o>"); table.claimAnonymous(inner, "<i>") }
    else { table.claimAnonymous(inner, "<i>"); table.claimAnonymous(outer, "<o>") }
    return table.nodes.map((n) => [n.id, n.parent])
  }
  const expected = [
    ["app.js#<module>", undefined],
    ["app.js#<o>", "app.js#<module>"],
    ["app.js#<i>", "app.js#<o>"],
    ["app.js#<i>.leaf", "app.js#<i>"],
  ]
  expect(claimBoth("outer-first")).toEqual(expected)
  expect(claimBoth("inner-first")).toEqual(expected)
})

test("exported: CommonJS and ES module forms, members follow their container", () => {
  const g = indexProject(tree({
    "lit.cjs": "function a() {}\nfunction fn() {}\nfunction hidden() {}\nmodule.exports = { a, b() {}, c: fn }\n",
    "cls.cjs": "class A { run() {} }\nclass B { run() {} }\nmodule.exports = A\n",
    "prop.cjs": "function g() {}\nfunction h() {}\nexports.g = g\n",
    "esm.js": "function b() {}\nfunction c() {}\nexport { b }\nexport const tools = { double(x) { return x } }\nconst local = { half(x) { return x } }\nexport class K { m() {} }\nexport function make() { return { get() {} } }\n",
  }))
  const exported = (file: string) => g.nodes.filter((n) => n.file === file && n.kind !== "module").map((n) => `${n.name}:${n.exported}`)
  expect(exported("lit.cjs")).toEqual(["a:true", "fn:true", "hidden:false", "b:true"])
  expect(exported("cls.cjs")).toEqual(["A:true", "A.run:true", "B:false", "B.run:false"])
  expect(exported("prop.cjs")).toEqual(["g:true", "h:false"])
  expect(exported("esm.js")).toEqual(["b:true", "c:false", "tools.double:true", "local.half:false", "K:true", "K.m:true", "make:true", "make.get:false"])
})

test("exported: a CommonJS file with the .js extension", () => {
  const g = indexProject(tree({
    "lit.js": "function a() {}\nfunction fn() {}\nfunction hidden() {}\nmodule.exports = { a, b() {}, c: fn }\n",
    "cls.js": "class A { run() {} }\nclass B { run() {} }\nmodule.exports = A\n",
    "prop.js": "function g() {}\nfunction h() {}\nexports.g = g\nexports.k = function () {}\n",
  }))
  const exported = (file: string) => g.nodes.filter((n) => n.file === file && n.kind !== "module").map((n) => `${n.name}:${n.exported}`)
  expect(exported("lit.js")).toEqual(["a:true", "fn:true", "hidden:false", "b:true"])
  expect(exported("cls.js")).toEqual(["A:true", "A.run:true", "B:false", "B.run:false"])
  expect(exported("prop.js")).toEqual(["g:true", "h:false", "k:true"])
})

test("an object literal assigned to an existing variable is named like a declared one", () => {
  const g = indexProject(tree({
    "bridge.js": `let bridge
function getBridge() {
  if (bridge) return bridge
  bridge = {
    async embed(texts) { return quiet(texts) },
    rerank: async (query, docs) => docs,
  }
  return bridge
}
function quiet(x) { return x }
module.exports = { getBridge }
`,
    "search.js": `const { getBridge } = require("./bridge")
async function searchQuestion(q) {
  const bridge = getBridge()
  return bridge.rerank(q, await bridge.embed([q]))
}
module.exports = { searchQuestion }
`,
  }))
  expect(g.nodes.filter((n) => n.file === "bridge.js" && n.kind !== "module").map((n) => `${n.name} ${n.parent ?? "-"}`)).toEqual([
    "getBridge -", "getBridge.bridge.embed bridge.js#getBridge", "getBridge.bridge.rerank bridge.js#getBridge", "quiet -"])
  expect(edgeList(g)).toEqual(expect.arrayContaining([
    "bridge.js#getBridge.bridge.embed -> bridge.js#quiet call sure",
    "search.js#searchQuestion -> bridge.js#getBridge call sure",
    "search.js#searchQuestion -> bridge.js#getBridge.bridge.embed call unsure name-match",
    "search.js#searchQuestion -> bridge.js#getBridge.bridge.rerank call unsure name-match",
  ]))
  expect(edgeList(g)).not.toContain("bridge.js#getBridge -> bridge.js#quiet call sure")
})

test("exported: an object literal assigned to an existing variable follows the variable", () => {
  const g = indexProject(tree({
    "api.cjs": "let api\napi = { run() {} }\nconst same = { run() {} }\nlet local\nlocal = { half: () => 1 }\nlet inner\nfunction make() { inner = { go() {} } }\nmodule.exports = { api, same, inner, make }\n",
  }))
  expect(g.nodes.filter((n) => n.file === "api.cjs" && n.kind !== "module").map((n) => `${n.name}:${n.exported}`)).toEqual([
    "api.run:true", "same.run:true", "local.half:false", "make:true", "make.inner.go:false"])
})
