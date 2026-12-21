import { expect, test } from "vitest"
import { defaultDetectors } from "../../src/core/indexer/entrypoints/registry.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { tree } from "./helpers/tree.js"

test("the graph says what was given from outside", () => {
  const graph = indexProject(tree({ "a.js": "function f() {}\n", "b/c.js": "" }), { ignore: ["b/**"] })
  expect(graph.schemaVersion).toBe(4)
  expect(graph.settings).toEqual({ effects: [], trailIgnore: [] })
  expect(graph.analysis).toEqual({ ignore: ["b/**"], detectors: defaultDetectors.map((d) => d.name) })
  expect(indexProject(tree({ "a.js": "" }), { detectors: [] }).analysis).toEqual({ ignore: [], detectors: [] })
})

test("file size includes the original line endings and all bytes of a UTF-8 character", () => {
  const source = "// \u03bb\r\nexport const x = 1\r\n"
  const graph = indexProject(tree({ "a.js": source, "empty.ts": "" }))
  expect(graph.files.map(file => file.bytes)).toEqual([Buffer.byteLength(source), 0])
})

test("every skipped file is listed with its reason", () => {
  const graph = indexProject(tree({ "a.js": "", "view.vue": "<template/>", "lib.min.js": "x", "big.js": "x".repeat(512 * 1024 + 1) }))
  expect(graph.skipped).toEqual([
    { path: "big.js", reason: "too-large" }, { path: "lib.min.js", reason: "minified" }, { path: "view.vue", reason: "unsupported" }])
  expect(graph.stats.skippedFiles).toBe(3)
})

test("functions written as properties of an object are members; exports and declarations are not", () => {
  const graph = indexProject(tree({
    "a.js": [
      "const api = { get() {}, set: function () {} }",
      "api.del = function () {}",
      "function make() { return { run() {} } }",
      "exports.plain = function () {}",
      "module.exports.other = () => {}",
      "function free() {}",
      "class K { m() {} }",
    ].join("\n"),
    "b.js": "module.exports = { listed() {} }\n",
    "c.mjs": "export default { def() {} }\n",
  }))
  const member = Object.fromEntries(graph.nodes.filter((n) => n.kind !== "module").map((n) => [n.id, n.member ?? false]))
  expect(member).toEqual({
    "a.js#api.get": true, "a.js#api.set": true, "a.js#api.del": true, "a.js#make": false, "a.js#make.run": true,
    "a.js#plain": false, "a.js#other": false, "a.js#free": false, "a.js#K": false, "a.js#K.m": false,
    "b.js#listed": false, "c.mjs#default.def": false,
  })
})

test("methods on a CommonJS export are members even when the method is wrapped", () => {
  const graph = indexProject(tree({
    "api.js": [
      "exports.api.get = function () {}",
      "module.exports.api.post = () => {}",
      "exports.api.put = wrap(() => {})",
      "exports['one.key'] = () => {}",
      "function C() { this.run = () => {} }",
    ].join("\n"),
    "obj.js": "module.exports = { api: { get() {} } }",
    "simple.ts": "export = { check() {} }",
  }))
  expect(graph.nodes.filter(n => n.member).map(n => n.id)).toEqual([
    "api.js#api.get", "api.js#api.post", "api.js#api.put", "api.js#C.run", "obj.js#api.get",
  ])
})

test("a file without imports and exports is a script", () => {
  const graph = indexProject(tree({
    "plain.js": "function f() {}\n", "esm.js": "export function f() {}\n", "cjs.js": "const x = require('./esm.js')\n",
    "typed.ts": "function f() {}\n", "exp.ts": "export const x = 1\n",
  }))
  expect(graph.files.filter((f) => f.script).map((f) => f.path)).toEqual(["plain.js", "typed.ts"])
})
