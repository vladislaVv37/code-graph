// test/core/commonjs.test.ts
// CommonJS where the compiler gives no target: `require` and `exports` are followed in a `.ts` file the way
// the compiler follows them in a `.js` file. A test that runs for both extensions has one expectation for both.
import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { Graph } from "../../src/core/model.js"
import { edgeList } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

type Ext = "js" | "ts"
const EXTS: Ext[] = ["js", "ts"]
const linesOf = (g: Graph, from: string, to: string, kind = "call", certainty = "sure") =>
  g.edges.find((e) => e.from === from && e.to === to && e.kind === kind && e.certainty === certainty)?.lines
const entries = (g: Graph) => g.entryPoints.map((e) => `${e.id} -> ${e.nodes.join(", ")}`)
const externals = (g: Graph) => g.nodes.flatMap((n) => n.externalCalls.map((c) => `${n.id}: ${c.module} ${c.name} ${c.count}`))
const counts = (g: Graph) => ({ unlinked: g.stats.unlinkedReferences, memberCalls: g.stats.unresolvedMemberCalls })

const twin = (e: Ext) => ({
  [`lib.${e}`]: `function helper(x) { return x }
exports.twice = (x) => helper(helper(x))
exports.helper = helper
exports.late = function () { return exports.twice(1) }
module.exports.extra = () => 0
`,
  [`tools.${e}`]: `const base = (x) => x
module.exports = { base, shout(s) { return s }, loud: (s) => s }
`,
  [`single.${e}`]: `class Single {}
module.exports = Single
`,
  [`esm.${e}`]: `export function named() {}
`,
  [`main.${e}`]: `const lib = require("./lib")
const { twice, helper: h } = require("./lib")
const base = require("./tools").base
const Single = require("./single")
const esm = require("./esm")
const extra = lib.extra
function run(list) {
  lib.twice(1)
  twice(2)
  h(3)
  base(4)
  new Single()
  require("./tools").shout("a")
  lib.late()
  esm.named()
  extra()
  return list.filter(lib.helper)
}
run([])
`,
})
for (const e of EXTS) test(`require and exports: a module, destructured names, a name read from a module (.${e})`, () => {
  const g = indexProject(tree(twin(e)))
  expect(edgeList(g)).toEqual([
    `lib.${e}#late -> lib.${e}#twice call sure`,
    `lib.${e}#twice -> lib.${e}#helper call sure`,
    `main.${e}#<module> -> lib.${e}#extra ref sure`,
    `main.${e}#<module> -> main.${e}#run call sure`,
    `main.${e}#run -> esm.${e}#named call sure`,
    `main.${e}#run -> lib.${e}#extra call sure`,
    `main.${e}#run -> lib.${e}#helper call sure`,
    `main.${e}#run -> lib.${e}#helper ref sure`,
    `main.${e}#run -> lib.${e}#late call sure`,
    `main.${e}#run -> lib.${e}#twice call sure`,
    `main.${e}#run -> single.${e}#Single call sure`,
    `main.${e}#run -> tools.${e}#base call sure`,
    `main.${e}#run -> tools.${e}#shout call sure`,
  ])
  expect(linesOf(g, `main.${e}#run`, `lib.${e}#twice`)).toEqual([8, 9])
  expect(linesOf(g, `main.${e}#<module>`, `lib.${e}#extra`, "ref")).toEqual([6])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 1 })                 // list.filter
  expect(entries(g)).toEqual([`script:main.${e} -> main.${e}#<module>`])
})

const deep = (e: Ext) => ({
  [`obj.${e}`]: `const padMode = { enterHistory() {} }
exports.padMode = padMode
exports.tools = { sharpen: () => {}, nested: { deep() {} } }
class Box { static make() {} open() {} }
exports.Box = Box
`,
  [`main.${e}`]: `const tools = require("./obj").tools
const { Box } = require("./obj")
function go() {
  require("./obj").padMode.enterHistory()
  tools.sharpen()
  tools.nested.deep()
  Box.make()
  new Box().open()
}
go()
`,
})
for (const e of EXTS) test(`further names are read from the value the first name gave (.${e})`, () => {
  const g = indexProject(tree(deep(e)))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> obj.${e}#Box call sure`,
    `main.${e}#go -> obj.${e}#Box.make call sure`,
    // an object made with \`new\` in the requiring file: typed in .js, name matching in .ts
    `main.${e}#go -> obj.${e}#Box.open call ${e === "js" ? "sure" : "unsure name-match"}`,
    `main.${e}#go -> obj.${e}#padMode.enterHistory call sure`,
    `main.${e}#go -> obj.${e}#tools.nested.deep call sure`,
    `main.${e}#go -> obj.${e}#tools.sharpen call sure`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

const values = (e: Ext) => ({
  [`fn.${e}`]: "module.exports = function make() {}\nmodule.exports.helper = () => {}\n",
  [`arrow.${e}`]: "module.exports = () => {}\n",
  [`wrapped.${e}`]: `const wrap = (f) => f
exports.list = wrap(async (req, res) => {})
`,
  [`es.${e}`]: "export default function main() {}\nexport const side = () => {}\n",
  [`main.${e}`]: `const make = require("./fn")
const arrow = require("./arrow")
const { list } = require("./wrapped")
const es = require("./es")
function go() {
  make()
  make.helper()
  arrow()
  list()
  es.default()
  es.side()
}
go()
`,
})
for (const e of EXTS) test(`the value of a module, a wrapper binding, an ES module (.${e})`, () => {
  const g = indexProject(tree(values(e)))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> arrow.${e}#module.exports call sure`,
    `main.${e}#go -> es.${e}#main call sure`,
    `main.${e}#go -> es.${e}#side call sure`,
    `main.${e}#go -> fn.${e}#helper call sure`,
    `main.${e}#go -> fn.${e}#module.exports call sure`,
    `main.${e}#go -> wrapped.${e}#list call sure`,
    `wrapped.${e}#list -> wrapped.${e}#wrap call sure`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) test(`the value of a module is a named object (.${e})`, () => {
  const g = indexProject(tree({
    [`api.${e}`]: "const api = { get() {}, post: () => {} }\nmodule.exports = api\n",
    [`main.${e}`]: `const api = require("./api")
const { post } = require("./api")
function go() {
  api.get()
  post()
  require("./api").post()
  api["get"]()
}
go()
`,
  }))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> api.${e}#api.get call sure`,
    `main.${e}#go -> api.${e}#api.post call sure`,
  ])
  expect(linesOf(g, `main.${e}#go`, `api.${e}#api.get`)).toEqual([4, 7])
  expect(linesOf(g, `main.${e}#go`, `api.${e}#api.post`)).toEqual([5, 6])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) test(`the value of a module is an instance (.${e})`, () => {
  const g = indexProject(tree({
    [`store.${e}`]: "class Store { load() {} }\nmodule.exports = new Store()\n",
    [`main.${e}`]: 'const store = require("./store")\nfunction go() { store.load() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#<module> -> store.${e}#<module> import sure`,
    `main.${e}#go -> store.${e}#Store.load call sure`,
    `store.${e}#<module> -> store.${e}#Store call sure`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

const handedOn = (e: Ext, index: string, last: string) => ({
  [`pad.${e}`]: "exports.save = () => {}\n",
  [`tools.${e}`]: "module.exports = function sharpen() {}\n",
  [`index.${e}`]: index,
  [`main.${e}`]: `const index = require("./index")
const { pad, tools } = require("./index")
function go() {
  index.pad.save()
  pad.save()
  tools()
  index.tools()
  index.${last}()
}
go()
`,
})
for (const e of EXTS) for (const [title, index, last] of [
  ["assignments", 'const tools = require("./tools")\nexports.pad = require("./pad")\nexports.tools = tools\nmodule.exports.again = require("./pad").save\n', "again"],
  ["an export list", 'const tools = require("./tools")\nmodule.exports = { pad: require("./pad"), tools, save: require("./pad").save }\n', "save"],
]) test(`an index file hands modules on: ${title} (.${e})`, () => {
  const g = indexProject(tree(handedOn(e, index, last)))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> pad.${e}#save call sure`,
    `main.${e}#go -> tools.${e}#module.exports call sure`,
  ])
  expect(linesOf(g, `main.${e}#go`, `pad.${e}#save`)).toEqual([4, 5, 8])
  expect(linesOf(g, `main.${e}#go`, `tools.${e}#module.exports`)).toEqual([6, 7])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) for (const [title, index] of [
  ["exports.name", 'exports.tools = require("./tools")\n'],
  ["module.exports.name", 'module.exports.tools = require("./tools")\n'],
  ["an export list", 'module.exports = { tools: require("./tools") }\n'],
]) test(`a module handed on by a require written in place is reached through the index file: ${title} (.${e})`, () => {
  const g = indexProject(tree({
    [`tools.${e}`]: "module.exports = function sharpen() {}\n",
    [`index.${e}`]: index,
    [`main.${e}`]: `const index = require("./index")
const { tools } = require("./index")
function use(f) { return f }
function go() {
  index.tools()
  require("./index").tools()
  tools()
  new index.tools()
  use(index.tools)
}
go()
`,
  }))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> main.${e}#use call sure`,
    `main.${e}#go -> tools.${e}#module.exports call sure`,
    `main.${e}#go -> tools.${e}#module.exports ref sure`,
  ])
  expect(linesOf(g, `main.${e}#go`, `tools.${e}#module.exports`)).toEqual([5, 6, 7, 8])
  expect(linesOf(g, `main.${e}#go`, `tools.${e}#module.exports`, "ref")).toEqual([9])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) test(`an export assigned to a require written in place and to a function links both (.${e})`, () => {
  const g = indexProject(tree({
    [`other.${e}`]: "module.exports = function other() {}\n",
    [`lib.${e}`]: 'exports.pick = require("./other")\nif (process.env.X) exports.pick = () => 2\n',
    [`main.${e}`]: 'const lib = require("./lib")\nfunction go() { return lib.pick() }\n',
  }))
  expect(edgeList(g)).toEqual([`main.${e}#go -> lib.${e}#pick call sure`, `main.${e}#go -> other.${e}#module.exports call sure`])
})

for (const e of EXTS) test(`a property of a plain object holds a require written in place (.${e})`, () => {
  const g = indexProject(tree({
    [`users.${e}`]: "module.exports = function users() {}\n",
    [`main.${e}`]: 'const handlers = { users: require("./users") }\nfunction go() { handlers.users() }\n',
  }))
  expect(edgeList(g)).toEqual([`main.${e}#go -> users.${e}#module.exports call sure`])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) test(`a loop through a require written in place ends without a target (.${e})`, () => {
  const g = indexProject(tree({
    [`a.${e}`]: 'exports.x = require("./b")\n',
    [`b.${e}`]: 'module.exports = require("./a").x\n',
    [`main.${e}`]: 'const a = require("./a")\nfunction go() { a.x() }\n',
  }))
  expect(edgeList(g)).toEqual([])
  // a.x() is counted as it was: in .js the compiler gives the name a symbol and the call is a reference to a non-node,
  // in .ts it is a call by name that no member of the project answers
  expect(counts(g)).toEqual(e === "js" ? { unlinked: 1, memberCalls: 0 } : { unlinked: 0, memberCalls: 1 })
})

for (const e of EXTS) test(`a require written in place that leads to no file of the project is counted as before (.${e})`, () => {
  const g = indexProject(tree({
    "data.json": "{}\n",
    "types.d.ts": "declare function typed(): void\nexport = typed\n",   // a value of its own, were the file followed
    [`lib.${e}`]: `const name = process.argv[2]
exports.pkg = require("left-pad")
exports.absent = require("./absent")
exports.json = require("./data.json")
exports.typed = require("./types")
exports.byName = require(name)
`,
    [`main.${e}`]: `const lib = require("./lib")
function go() {
  lib.pkg()
  lib.absent()
  lib.json()
  lib.typed()
  lib.byName()
}
`,
  }))
  expect(edgeList(g)).toEqual([])
  expect(counts(g)).toEqual({ unlinked: 3, memberCalls: 0 })                 // the .json file, the .d.ts file, require(name)
  expect(g.stats.dynamicCalls).toBe(1)
  expect(g.stats.unresolvedImports).toEqual([{ file: `lib.${e}`, specifier: "./absent", line: 3 }])
})

for (const [title, index] of [
  ["assignments", 'exports.pick = require("./lib/pick")\nmodule.exports.omit = require("./lib/omit")\n'],
  ["an export list", 'module.exports = { pick: require("./lib/pick"), omit: require("./lib/omit") }\n'],
]) test(`the entry file of a package hands modules on by require written in place, their functions are export entry points: ${title}`, () => {
  const g = indexProject(tree({
    "package.json": '{ "main": "index.js" }',
    "index.js": index,
    "lib/pick.js": "module.exports = function pick() {}\n",
    "lib/omit.js": "module.exports = function omit() {}\n",
  }))
  expect(entries(g)).toEqual([
    "export:lib/omit.js#module.exports -> lib/omit.js#module.exports",
    "export:lib/pick.js#module.exports -> lib/pick.js#module.exports",
  ])
})

test("export default of a require written in place: a default import reaches the value of that module", () => {
  const g = indexProject(tree({
    "impl.ts": "module.exports = function impl() {}\n",
    "lib.ts": 'export default require("./impl")\n',
    "main.ts": 'import lib from "./lib"\nexport function go() { return lib() }\n',
  }))
  expect(edgeList(g)).toEqual(["main.ts#go -> impl.ts#module.exports call sure"])
})

for (const e of EXTS) test(`module.exports = require(…), and a loop of them (.${e})`, () => {
  const g = indexProject(tree({
    [`index.${e}`]: 'module.exports = require("./impl")\n',
    [`impl.${e}`]: "exports.work = () => {}\n",
    [`loop-a.${e}`]: 'module.exports = require("./loop-b")\n',
    [`loop-b.${e}`]: 'module.exports = require("./loop-a")\n',
    [`main.${e}`]: 'const api = require("./index")\nconst loop = require("./loop-a")\nfunction go() { api.work(); loop.work() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([`main.${e}#<module> -> main.${e}#go call sure`, `main.${e}#go -> impl.${e}#work call sure`])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 1 })                 // loop.work(): the loop ends without a target
})

for (const e of EXTS) test(`module.exports = a name bound by require (.${e})`, () => {
  const g = indexProject(tree({
    [`impl.${e}`]: "exports.work = () => {}\n",
    [`index.${e}`]: 'const impl = require("./impl")\nmodule.exports = impl\n',
    [`main.${e}`]: 'const api = require("./index")\nfunction go() { api.work() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([`main.${e}#<module> -> main.${e}#go call sure`, `main.${e}#go -> impl.${e}#work call sure`])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) test(`one export assigned twice gives both targets (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: "exports.pick = () => 1\nif (process.env.X) exports.pick = () => 2\n",
    [`main.${e}`]: 'const lib = require("./lib")\nfunction go() { lib.pick() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> lib.${e}#pick call sure`,
    `main.${e}#go -> lib.${e}#pick~2 call sure`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) for (const [title, second, target] of [
  ["exports twice", "exports.pick = other", "other"],
  ["exports, then module.exports", "module.exports.pick = other", "other"],
  ["then a function written in place", "exports.pick = () => 2", "pick"],
]) test(`an export assigned twice to functions declared in the file links both: ${title} (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: `function impl() { return 1 }\nfunction other() { return 2 }\nexports.pick = impl\nif (process.env.X) ${second}\n`,
    [`main.${e}`]: 'const lib = require("./lib")\nfunction go() { return lib.pick() }\n',
  }))
  expect(edgeList(g)).toEqual([`main.${e}#go -> lib.${e}#impl call sure`, `main.${e}#go -> lib.${e}#${target} call sure`])
})

for (const e of EXTS) test(`the value of a module assigned twice to functions declared in the file links both (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: "function impl() { return 1 }\nfunction other() { return 2 }\nmodule.exports = impl\nif (process.env.X) module.exports = other\n",
    [`main.${e}`]: 'const lib = require("./lib")\nfunction go() { return lib() }\n',
  }))
  expect(edgeList(g)).toEqual([`main.${e}#go -> lib.${e}#impl call sure`, `main.${e}#go -> lib.${e}#other call sure`])
})

for (const e of EXTS) test(`exports assigned inside a block and inside a function (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: `function connect() {}
if (typeof exports === "object") {
  exports.connect = connect
}
function setup() { exports.late = () => {} }
`,
    [`main.${e}`]: 'const lib = require("./lib")\nfunction go() { lib.connect(); lib.late() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> lib.${e}#connect call sure`,
    `main.${e}#go -> lib.${e}#setup.late call sure`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) test(`chained assignments are read no better than the compiler reads them (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: "exports.a = exports.b = () => 1\n",
    [`fn.${e}`]: "module.exports = exports = function run() {}\n",
    [`main.${e}`]: 'const lib = require("./lib")\nconst run = require("./fn")\nfunction go() { lib.a(); lib.b(); run() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([`main.${e}#<module> -> main.${e}#go call sure`, `main.${e}#go -> lib.${e}#b call sure`])
  expect(counts(g)).toEqual({ unlinked: 2, memberCalls: 0 })                 // lib.a() and run()
})

const sameName = (e: Ext) => ({
  [`a.${e}`]: 'exports.run = () => "a"\n',
  [`b.${e}`]: 'exports.run = () => "b"\n',
  [`one.${e}`]: `const dep = require("./a")
const { run } = require("./a")
const helper = () => 1
exports.one = () => dep.run() + run() + helper()
`,
  [`two.${e}`]: `const dep = require("./b")
const { run } = require("./b")
const helper = () => 2
exports.two = () => dep.run() + run() + helper()
`,
})
for (const e of EXTS) test(`one name in two files: each file has its own (.${e})`, () => {
  const g = indexProject(tree(sameName(e)))
  expect(edgeList(g)).toEqual([
    `one.${e}#one -> a.${e}#run call sure`,
    `one.${e}#one -> one.${e}#helper call sure`,
    `two.${e}#two -> b.${e}#run call sure`,
    `two.${e}#two -> two.${e}#helper call sure`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

test("scripts that share globals stay scripts", () => {
  const g = indexProject(tree({
    "plain.ts": "function shared() { return 1 }\n",
    "user.ts": "function go() { return shared() }\ngo()\n",
  }))
  expect(edgeList(g)).toEqual(["user.ts#<module> -> user.ts#go call sure", "user.ts#go -> plain.ts#shared call sure"])
})

for (const e of EXTS) test(`a folder with Cyrillic letters and a space (.${e})`, () => {
  const g = indexProject(tree({
    [`папка с пробелом/lib.${e}`]: "exports.f = () => 1\n",
    [`папка с пробелом/main.${e}`]: 'const lib = require("./lib")\nfunction go() { return lib.f() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([
    `папка с пробелом/main.${e}#<module> -> папка с пробелом/main.${e}#go call sure`,
    `папка с пробелом/main.${e}#go -> папка с пробелом/lib.${e}#f call sure`,
  ])
})

for (const e of EXTS) test(`call, apply and bind of a required function (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: "exports.twice = (x) => x\n",
    [`main.${e}`]: `const lib = require("./lib")
const { twice } = require("./lib")
function go() {
  lib.twice.call(null, 1)
  twice.apply(null, [1])
  return lib.twice.bind(null)
}
go()
`,
  }))
  expect(edgeList(g)).toEqual([
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> lib.${e}#twice call sure`,
    `main.${e}#go -> lib.${e}#twice ref sure`,
  ])
  expect(linesOf(g, `main.${e}#go`, `lib.${e}#twice`)).toEqual([4, 5])
  expect(linesOf(g, `main.${e}#go`, `lib.${e}#twice`, "ref")).toEqual([6])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

for (const e of EXTS) test(`route handlers through require (.${e})`, () => {
  const g = indexProject(tree({
    [`handlers.${e}`]: `exports.list = (req, res) => { res.json([]) }
exports.one = function (req, res) { res.json({}) }
`,
    [`app.${e}`]: `const express = require("express")
const handlers = require("./handlers")
const { list } = require("./handlers")
const app = express()
app.get("/users", list)
app.get("/users/:id", handlers.one)
app.listen(3000)
`,
  }))
  expect(edgeList(g)).toEqual([`app.${e}#<module> -> handlers.${e}#list ref sure`, `app.${e}#<module> -> handlers.${e}#one ref sure`])
  expect(entries(g)).toEqual([
    `route:GET /users -> handlers.${e}#list`,
    `route:GET /users/:id -> handlers.${e}#one`,
    `script:app.${e} -> app.${e}#<module>`,
  ])
  expect(externals(g)).toEqual([
    `app.${e}#<module>: express app.get 2`,
    `app.${e}#<module>: express app.listen 1`,
    `app.${e}#<module>: express default 1`,
    `handlers.${e}#list: express res.json 1`,
    `handlers.${e}#one: express res.json 1`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 3 })
})

for (const e of EXTS) test(`a route handler reached through a require written in place (.${e})`, () => {
  const g = indexProject(tree({
    [`users.${e}`]: "module.exports = function users(req, res) {}\n",
    [`items.${e}`]: "module.exports = function items(req, res) {}\n",
    [`api.${e}`]: 'exports.items = require("./items")\n',
    [`app.${e}`]: `const express = require("express")
const api = require("./api")
const handlers = { users: require("./users") }
const app = express()
app.get("/users", handlers.users)
app.get("/items", api.items)
app.listen(3000)
`,
  }))
  expect(entries(g)).toEqual([
    `route:GET /items -> items.${e}#module.exports`,
    `route:GET /users -> users.${e}#module.exports`,
    `script:app.${e} -> app.${e}#<module>`,
  ])
  expect(edgeList(g)).toEqual([
    `app.${e}#<module> -> items.${e}#module.exports ref sure`,
    `app.${e}#<module> -> users.${e}#module.exports ref sure`,
  ])
})

for (const e of EXTS) test(`routers through require keep their prefixes (.${e})`, () => {
  const g = indexProject(tree({
    [`routes.${e}`]: `const express = require("express")
const router = express.Router()
router.get("/users", function list(req, res) {})
module.exports = router
`,
    [`named.${e}`]: `const { Router } = require("express")
const admin = Router()
admin.get("/stats", function stats(req, res) {})
exports.admin = admin
`,
    [`app.${e}`]: `const express = require("express")
const { admin } = require("./named")
const routes = require("./routes")
const app = express()
app.use("/api", require("./routes"))
app.use("/v2", routes)
app.use("/admin", admin)
app.use("/admin2", require("./named").admin)
app.listen(3000)
`,
  }))
  expect(entries(g)).toEqual([
    `route:GET /admin/stats -> named.${e}#<GET /admin/stats>`,
    `route:GET /admin2/stats -> named.${e}#<GET /admin/stats>`,
    `route:GET /api/users -> routes.${e}#<GET /api/users>`,
    `route:GET /v2/users -> routes.${e}#<GET /api/users>`,
    `script:app.${e} -> app.${e}#<module>`,
  ])
  expect(edgeList(g)).toEqual([`app.${e}#<module> -> named.${e}#<module> import sure`, `app.${e}#<module> -> routes.${e}#<module> import sure`])
  expect(externals(g)).toEqual([
    `app.${e}#<module>: express app.listen 1`,
    `app.${e}#<module>: express app.use 4`,
    `app.${e}#<module>: express default 1`,
    `named.${e}#<module>: express Router 1`,
    `named.${e}#<module>: express admin.get 1`,
    `routes.${e}#<module>: express Router 1`,
    `routes.${e}#<module>: express router.get 1`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 7 })
})

for (const e of EXTS) test(`an instance behind an export; the value a call returned is not followed (.${e})`, () => {
  const g = indexProject(tree({
    [`db.${e}`]: `class Db { get(key) { return key } }
exports.db = new Db()
exports.make = () => new Db()
`,
    [`main.${e}`]: `const { db } = require("./db")
function go() {
  db.get("a")
  require("./db").db.get("b")
  require("./db").make().get("c")
}
go()
`,
  }))
  expect(edgeList(g)).toEqual([
    `db.${e}#<module> -> db.${e}#Db call sure`,
    `db.${e}#make -> db.${e}#Db call sure`,
    `main.${e}#<module> -> db.${e}#<module> import sure`,
    `main.${e}#<module> -> main.${e}#go call sure`,
    `main.${e}#go -> db.${e}#<module> import sure`,
    `main.${e}#go -> db.${e}#Db.get call sure`,
    `main.${e}#go -> db.${e}#make call sure`,
  ])
  expect(linesOf(g, `main.${e}#go`, `db.${e}#<module>`, "import")).toEqual([4, 5])
  // line 5, the value \`make()\` returned: the compiler types it in .js; in .ts it is a call by name, and \`get\` is a built-in name
  expect(linesOf(g, `main.${e}#go`, `db.${e}#Db.get`)).toEqual(e === "js" ? [3, 4, 5] : [3, 4])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: e === "js" ? 0 : 1 })
  expect(g.unresolved).toEqual(e === "js" ? [] : [
    { name: "get", reason: "builtin-name", candidates: ["db.ts#Db.get"], sites: [{ from: "main.ts#go", line: 5 }] },
  ])
})

for (const e of EXTS) test(`what has no target stays with the rules as they were (.${e})`, () => {
  const g = indexProject(tree({
    [`a.${e}`]: "exports.load = () => 1\nexports.count = 3\n",
    [`main.${e}`]: `const a = require("./a")
const { nothing } = require("./a")
const fs = require("node:fs")
function run() {
  a.missing()
  nothing()
  a.count()
  require("./absent").f()
  fs.readFileSync("x")
  require("left-pad")("x")
}
run()
`,
  }))
  expect(edgeList(g)).toEqual([`main.${e}#<module> -> main.${e}#run call sure`])
  // a.count() is unlinked in both; nothing() is an alias to nothing in .js (counted nowhere) and a destructured variable in .ts (unlinked)
  expect(counts(g)).toEqual({ unlinked: e === "js" ? 1 : 2, memberCalls: 1 })   // a.missing()
  expect(g.stats.unresolvedImports).toEqual([{ file: `main.${e}`, specifier: "./absent", line: 8 }])
  expect(externals(g)).toEqual([`main.${e}#run: left-pad default 1`, `main.${e}#run: node:fs readFileSync 1`])
})

for (const e of EXTS) test(`Object.assign on exports is not read (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: "function f() {}\nfunction g() {}\nObject.assign(module.exports, { f })\nObject.assign(exports, { g })\n",
    [`main.${e}`]: 'const lib = require("./lib")\nfunction go() { lib.f(); lib.g() }\ngo()\n',
  }))
  expect(edgeList(g)).toEqual([
    `lib.${e}#<module> -> lib.${e}#f ref sure`,
    `lib.${e}#<module> -> lib.${e}#g ref sure`,
    `main.${e}#<module> -> lib.${e}#<module> import sure`,
    `main.${e}#<module> -> main.${e}#go call sure`,
  ])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 2 })
})

for (const e of EXTS) test(`a file with a syntax error does not stop the others (.${e})`, () => {
  const g = indexProject(tree({
    [`lib.${e}`]: "exports.f = () => 1\n",
    [`broken.${e}`]: 'const lib = require("./lib"\nfunction half( {\n  lib.f(\n',
    [`main.${e}`]: 'const lib = require("./lib")\nfunction go() { return lib.f() }\ngo()\n',
  }))
  expect(edgeList(g)).toContain(`main.${e}#go -> lib.${e}#f call sure`)
})

test("the shapes of a real project: TypeScript modules that use require and exports", () => {
  const g = indexProject(tree({
    "db/Pad.ts": `import { strict } from "node:assert"
const padManager = require("./PadManager")
exports.cleanText = (txt: string): string => txt.replace(/\\r\\n/g, "\\n")
class Pad {
  setText(text: string) { strict(text); return exports.cleanText(text) }
  async remove() { await padManager.removePad(this) }
}
exports.Pad = Pad
`,
    "db/PadManager.ts": `const { Pad } = require("./Pad")
const CustomError = require("../utils/customError")
exports.getPad = async (id: string) => { if (!id) throw new CustomError("no id"); return new Pad() }
exports.removePad = (pad: unknown) => {}
`,
    "utils/customError.ts": `class CustomError extends Error {}
module.exports = CustomError
`,
    "utils/Settings.ts": `export default { title: "x" }
`,
    "db/API.ts": `import settings from "../utils/Settings"
const padManager = require("./PadManager")
const cleanText = require("./Pad").cleanText
export const setPadText = async (id: string, text: string) => {
  await padManager.getPad(id)
  return cleanText(text) + settings.title
}
`,
  }))
  expect(edgeList(g)).toEqual([
    "db/API.ts#setPadText -> db/Pad.ts#cleanText call sure",
    "db/API.ts#setPadText -> db/PadManager.ts#getPad call sure",
    "db/API.ts#setPadText -> utils/Settings.ts#<module> read sure",
    "db/Pad.ts#Pad.remove -> db/PadManager.ts#removePad call sure",
    "db/Pad.ts#Pad.setText -> db/Pad.ts#cleanText call sure",
    "db/PadManager.ts#getPad -> db/Pad.ts#Pad call sure",
    "db/PadManager.ts#getPad -> utils/customError.ts#CustomError call sure",
  ])
  expect(linesOf(g, "db/API.ts#setPadText", "db/Pad.ts#cleanText")).toEqual([6])
  expect(linesOf(g, "db/Pad.ts#Pad.setText", "db/Pad.ts#cleanText")).toEqual([5])
  expect(linesOf(g, "db/PadManager.ts#getPad", "db/Pad.ts#Pad")).toEqual([3])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
  expect(externals(g)).toEqual(["db/Pad.ts#Pad.setText: node:assert strict 1"])
})

test("one site, one target: a call with a target takes no part in name matching", () => {
  const g = indexProject(tree({
    "a.ts": "exports.load = () => 1\n",
    "b.ts": "exports.load = () => 2\n",
    "c.ts": "const obj = { load() { return 3 } }\nmodule.exports = { obj }\n",
    "main.ts": `const a = require("./a")
export function run(x: any) {
  a.load()
  x.load()
}
`,
  }))
  expect(edgeList(g)).toEqual(["main.ts#run -> a.ts#load call sure", "main.ts#run -> c.ts#obj.load call unsure name-match"])
  expect(linesOf(g, "main.ts#run", "a.ts#load")).toEqual([3])
  expect(linesOf(g, "main.ts#run", "c.ts#obj.load", "call", "unsure")).toEqual([4])
})

test("JavaScript and TypeScript files require each other", () => {
  const g = indexProject(tree({
    "old.js": "exports.legacy = function () {}\nmodule.exports.other = () => {}\n",
    "list.cjs": "function f() {}\nfunction g() {}\nmodule.exports = { f, g }\n",
    "new.ts": "exports.fresh = () => {}\n",
    "use.js": 'const fresh = require("./new").fresh\nconst n = require("./new")\nfunction a() { fresh(); n.fresh() }\na()\n',
    "use.ts": 'const { legacy } = require("./old")\nconst o = require("./old")\nconst { f } = require("./list.cjs")\nexport function b() { legacy(); o.other(); f(); require("./list.cjs").g() }\n',
  }))
  expect(edgeList(g)).toEqual([
    "use.js#<module> -> use.js#a call sure",
    "use.js#a -> new.ts#fresh call sure",
    "use.ts#b -> list.cjs#f call sure",
    "use.ts#b -> list.cjs#g call sure",
    "use.ts#b -> old.js#legacy call sure",
    "use.ts#b -> old.js#other call sure",
  ])
  expect(linesOf(g, "use.js#a", "new.ts#fresh")).toEqual([3])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})

test("names that only look like CommonJS", () => {
  const g = indexProject(tree({
    "lib.ts": "exports.run = () => {}\n",
    "main.ts": `export function a(exports: { run(): void }) { exports.run() }
export function b(module: any) { module.exports.run() }
export function d() { exports.run() }
`,
  }))
  expect(edgeList(g)).toEqual([])                                            // a: a typed parameter; b: a parameter; d: this file exports no run
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 2 })
})

test("an import of a CommonJS TypeScript file", () => {
  const g = indexProject(tree({
    "lib.ts": "exports.run = () => {}\nexports.stop = () => {}\n",
    "mod.ts": 'import { strict } from "node:assert"\nexports.check = () => strict(true)\n',
    "single.ts": "class Single {}\nmodule.exports = Single\n",
    "fn.ts": "module.exports = function make() {}\nmodule.exports.helper = () => {}\n",
    "main.ts": `import lib = require("./lib")
import make = require("./fn")
import { check } from "./mod"
import * as mod from "./mod"
import { stop } from "./lib"
import Single from "./single"
export function go() { lib.run(); check(); mod.check(); stop(); make(); make.helper(); return new Single() }
`,
  }))
  expect(edgeList(g)).toEqual([
    "main.ts#go -> fn.ts#helper call sure",
    "main.ts#go -> fn.ts#module.exports call sure",
    "main.ts#go -> lib.ts#run call sure",
    "main.ts#go -> lib.ts#stop call sure",
    "main.ts#go -> mod.ts#check call sure",
    "main.ts#go -> single.ts#Single call sure",
  ])
  expect(linesOf(g, "main.ts#go", "mod.ts#check")).toEqual([7])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
  expect(externals(g)).toEqual(["mod.ts#check: node:assert strict 1"])
})

test("a JavaScript file with import and exports: the compiler does not take it for CommonJS, the rule reads its exports", () => {
  const g = indexProject(tree({
    "mix.js": 'import fs from "node:fs"\nexports.go = () => fs.readFileSync("x")\n',
    "use.js": 'const { go } = require("./mix")\nconst m = require("./mix")\nfunction a() { go(); m.go() }\na()\n',
  }))
  expect(edgeList(g)).toEqual(["use.js#<module> -> use.js#a call sure", "use.js#a -> mix.js#go call sure"])
  expect(linesOf(g, "use.js#a", "mix.js#go")).toEqual([3])
  expect(counts(g)).toEqual({ unlinked: 0, memberCalls: 0 })
})
