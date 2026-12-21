import { expect, test } from "vitest"
import { buildReport } from "../../src/core/changes/report.js"
import { blastRadius } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { resolveQuery, search } from "../../src/core/graph/search.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { tree } from "./helpers/tree.js"

const index = (files: Record<string, string>) => buildIndex(indexProject(tree(files)))

test("a change to a data module reaches actual value readers, not types or unused imports", () => {
  const make = (v: number) => index({
    "config.ts": "export type ID = number\nexport const rate = " + v,
    "bridge.ts": "export {rate} from './config'",
    "a.ts": "import {rate as vat} from './bridge'\nexport function tax(n:number){return vat * n}\nexport function unrelated() {}",
    "b.ts": "import * as config from './config'\nexport const next = config.rate+2",
    "c.ts": "import type {ID} from './config'\nexport const x: ID = 0",
    "d.ts": "import {rate} from './config'\nexport function nothing(){}",
    "run.ts": "import {tax} from './a'\ntax(7)",
  })
  const before = make(1), after = make(2)
  const radius = blastRadius(after, ["config.ts#<module>"])
  expect(radius.upstream.map(n => n.id)).toEqual(["a.ts#tax", "b.ts#<module>", "run.ts#<module>"])
  expect(radius.edges.filter(e => e.kind === "read")).toMatchObject([
    { from: "a.ts#tax", to: "config.ts#<module>", lines: [2] },
    { from: "b.ts#<module>", to: "config.ts#<module>", lines: [2] },
  ])
  expect(buildReport(before.graph, after.graph, null, null).affected).toMatchObject({ functions: 3, entryPoints: 1 })
})

test("CommonJS data and default object properties have readers without turning reads into calls", () => {
  const ix = index({
    "config.js": "exports.rate = 3",
    "calc.js": "const {rate} = require('./config')\nexports.total = x => x * rate",
    "obj.ts": "export default { factor: 4 }",
    "price.ts": "import obj from './obj'\nexport function price() { return obj.factor }",
  })
  expect(ix.graph.edges.filter(e => e.kind === "read").map(e => [e.from,e.to])).toEqual([
    ["calc.js#total", "config.js#<module>"], ["price.ts#price", "obj.ts#<module>"],
  ])
})

test("a search by source name offers all nested functions with generated suffixes", () => {
  const ix = index({ "q.js": [
    "function handle(n){",
    " if(n===0){function deep(){} deep()}",
    " if(n===1){function deep(){} deep()}",
    " if(n===2){function deep(){} deep()}",
    "}",
    "function other(){function deep(){}}",
  ].join("\n") })
  for (const name of ["deep", "handle.deep"]) {
    const r = resolveQuery(ix, name)
    expect(r.status).toBe("ambiguous")
    expect(r.status === "ambiguous" && r.candidates.map(c => c.id)).toEqual([
      "q.js#handle.deep", "q.js#handle.deep~2", "q.js#handle.deep~3", ...(name === "deep" ? ["q.js#other.deep"] : []),
    ])
  }
  expect(resolveQuery(ix, "q.js#handle.deep~3")).toEqual({ status: "found", targets: ["q.js#handle.deep~3"] })
})

test("named callbacks own their calls, original names remain searchable alongside bindings", () => {
  const ix = index({
    "app.js": [
      "function work() {}",
      "app.on('mount', function onmount(){work()})",
      "app.get('/users',function listUsers(){work()})",
      "defineGetter(req,'protocol',function protocol(){work()})",
      "Object.defineProperty(req,'foo',{get:function getFoo(){work()}})",
      "module.exports = function factory(){work()}",
    ].join("\n"),
  })
  for (const name of ["onmount","listUsers","protocol","getFoo","factory"]) {
    const result = resolveQuery(ix, name)
    expect(result.status, name).toBe("found")
    if (result.status !== "found") continue
    expect(search(ix, name).some(h => h.id === result.targets[0])).toBe(true)
    expect(ix.outEdges.get(result.targets[0])).toContainEqual(expect.objectContaining({ to: "app.js#work", kind: "call" }))
  }
  expect(resolveQuery(ix, "factory")).toEqual(resolveQuery(ix, "app.js#module.exports"))
  expect(ix.inEdges.get("app.js#onmount")).toContainEqual(expect.objectContaining({ from: "app.js#<module>", kind: "ref" }))
  expect(resolveQuery(ix, "listUsers")).toEqual(resolveQuery(ix, "GET /users"))
})

test("command queries accept a path, a case-insensitive name or an unambiguous substring", () => {
  const ix = index({ "src/lib.js": "export function quoteShipping(){}\nexport function QUOTETax(){}" })
  for (const q of ["quoteShip", "quoteshipping", "ShIPpInG"]) {
    expect(resolveQuery(ix, q)).toEqual({ status: "found", targets: ["src/lib.js#quoteShipping"] })
  }
  expect(resolveQuery(ix, "quote")).toMatchObject({ status: "ambiguous" })
  expect(resolveQuery(ix, "src\\lib.js")).toEqual({ status: "found", targets: ix.graph.nodes.map(n => n.id) })
  expect(resolveQuery(ix, "src/lib.js#missing")).toEqual({ status: "not-found" })
})

test("data reads follow literal and computed indexing, built-in properties and primitive CommonJS exports", () => {
  const ix = index({
    "config.ts": "export const xs = [1, 2]\nexport const msg = 'hello'\nexport const obj = { rate: 5 }",
    "direct.ts": [
      "import {xs, msg, obj} from './config'",
      "function first(){ return xs[0] }",
      "function last(){ return xs.at(-1) }",
      "function size(){ return msg.length }",
      "function lookup(key){ return obj[key] }",
    ].join("\n"),
    "cjs.js": "module.exports = 3",
    "use.js": "function price(){ return require('./cjs') }",
    "types.ts": "import type {msg} from './config'\nfunction bad(){return msg}",
    "mixed.ts": "import {type msg, xs} from './config'\nfunction wrong(){return msg}\nfunction list(){return xs}",
    "a.ts": "const implicit = 3",
    "b.ts": "function other(){return implicit}",
  })
  expect(ix.graph.edges.filter(e => e.kind === "read").map(e => e.from)).toEqual([
    "direct.ts#first", "direct.ts#last", "direct.ts#lookup", "direct.ts#size", "mixed.ts#list", "use.js#price",
  ])
})

test("a service call does not add a data edge to the service object", () => {
  const ix = index({
    "api.ts": "export const service={ request:()=>42 }",
    "load.ts": "import {service} from './api'\nfunction load(){ return service.request() }",
  })
  expect(ix.outEdges.get("load.ts#load")).toEqual([
    { from: "load.ts#load", to: "api.ts#service.request", kind: "call", lines: [2], certainty: "sure" },
  ])
})

test("a named callback renaming an inner function keeps route and config entry points live", () => {
  const files = { "app.js": "boot(function init(){function list(){} app.get('/items', list)})" }
  for (const custom of [false, true]) {
    const ix = index(custom ? { ...files, "codegraph.config.json": '{"entryPoints":[{"file":"app.js","function":"init"}]}' } : files)
    const route = ix.graph.entryPoints.find(e => e.kind === "route")!
    expect(route.nodes).toEqual(["app.js#init.list"])
    for (const e of ix.graph.entryPoints) expect(e.nodes.every(id => ix.nodeById.has(id))).toBe(true)
    if (custom) expect(ix.graph.entryPoints.find(e => e.kind === "custom")?.nodes).toEqual(["app.js#init"])
    expect(ix.inEdges.get("app.js#init")).toContainEqual(expect.objectContaining({ kind: "ref" }))
  }
})
