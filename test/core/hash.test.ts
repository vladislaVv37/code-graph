import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { hashOwnText } from "../../src/core/indexer/ownText.js"
import { EMPTY_HASH } from "../../src/core/model.js"
import { tree } from "./helpers/tree.js"

const hashes = (files: Record<string, string>) => {
  const graph = indexProject(tree(files))
  return { node: Object.fromEntries(graph.nodes.map((n) => [n.id, n.hash])), file: Object.fromEntries(graph.files.map((f) => [f.path, f.hash])) }
}
/** The ids both trees have whose hash differs. */
const changed = (a: Record<string, string>, b: Record<string, string>) => {
  const x = hashes(a).node, y = hashes(b).node
  return Object.keys(x).filter((id) => id in y && x[id] !== y[id])
}

test("an edit of the comment above a function changes no node, only the file", () => {
  const a = { "a.ts": "/** Adds. */\nexport function add(x: number) { return x + 1 }\n" }
  const b = { "a.ts": "/** Adds one. */\nexport function add(x: number) { return x + 1 }\n" }
  expect(changed(a, b)).toEqual([])
  expect(hashes(a).file["a.ts"]).not.toBe(hashes(b).file["a.ts"])
})

test("a nested node added, removed or moved does not change its container", () => {
  const base = { "a.ts": "export function f() {}\n\nexport class K {\n  m() {}\n}\n\nexport function outer() {\n  const a = 1\n  return a\n}\n\nsetup()\nfunction setup() {}\n" }
  const more = { "a.ts": "export function f() {}\n\n/** New. */\nexport function g() {}\n\nexport class K {\n  m() {}\n\n  // second\n  n() {}\n}\n\nexport function outer() {\n  const a = 1\n\n  function inner() { return 2 }\n\n  return a\n}\n\nsetup()\nfunction setup() {}\n" }
  const moved = { "a.ts": "export function outer() {\n  const a = 1\n  return a\n}\n\nexport class K {\n  m() {}\n}\n\nsetup()\nfunction setup() {}\nexport function f() {}\n" }
  expect(changed(base, more)).toEqual([])
  expect(changed(more, base)).toEqual([])
  expect(changed(base, moved)).toEqual([])
})

test("a class and an object that get their first member keep their hash", () => {
  expect(changed({ "a.ts": "export class K {}\nexport const api = {}\n" }, { "a.ts": "export class K {\n  m() {}\n}\nexport const api = {\n  get() {},\n}\n" })).toEqual([])
})

test("only import and export lines changed: no node changes", () => {
  const a = { "a.ts": 'import { x } from "./b"\nexport function f() { return x }\n', "b.ts": "export const x = 1\nexport const y = 2\n",
    "c.js": 'const b = require("./d")\nfunction g() { return b }\nmodule.exports = { g }\n', "d.js": "exports.v = 1\n", "e.js": "exports.w = 2\n" }
  const b = { ...a,
    "a.ts": 'import { x, y } from "./b"\nimport * as all from "./b"\nexport { y }\nexport * from "./b"\nexport function f() { return x }\n',
    "c.js": 'const b = require("./d")\nconst { w } = require("./e")\nconst v = require("./d").v\nfunction g() { return b }\nmodule.exports = { g }\n' }
  expect(changed(a, b)).toEqual([])
})

test("a changed line that runs when the file is loaded changes the top-level code", () => {
  expect(changed({ "a.ts": "start(1)\nfunction start(n: number) {}\n" }, { "a.ts": "start(2)\nfunction start(n: number) {}\n" })).toEqual(["a.ts#<module>"])
  expect(changed({ "c.js": "module.exports = { a: 1 }\n" }, { "c.js": "module.exports = { a: 2 }\n" })).toEqual(["c.js#<module>"])
})

test("what counts as a change inside a function", () => {
  const f = (body: string) => ({ "a.ts": `export function f() {\n${body}}\n` })
  expect(changed(f("  return 1\n"), f("  return 1\n\n"))).toEqual([])                      // a blank line
  expect(changed(f("  return 1\n"), f("  return 1\r\n"))).toEqual([])                     // a line end
  expect(changed(f("  return 1\n"), f("  return  1\n"))).toEqual(["a.ts#f"])              // a space inside a line
  expect(changed(f("  // a\n  return 1\n"), f("  // b\n  return 1\n"))).toEqual(["a.ts#f"])   // a comment inside the body
  expect(changed(f("  return `a\nb`\n"), f("  return `a\n\nb`\n"))).toEqual(["a.ts#f"])   // a blank line inside a template
})

test("top-level code with nothing of its own has the hash of the empty text", () => {
  const { node } = hashes({ "a.ts": 'import { x } from "./b"\n\n/** Doc. */\nexport function f() { return x }\n', "b.ts": "export const x = 1\n" })
  expect(node["a.ts#<module>"]).toBe(EMPTY_HASH)
  expect(node["b.ts#<module>"]).not.toBe(EMPTY_HASH)
})

test("after several claims in one file, a nested one too, every hash is the one of its own text", () => {
  const src = [
    'const express = require("express")',
    "const app = express()",
    'app.get("/a", (req, res) => { res.send(1) })',
    'app.get("/b", (req, res) => {',
    '  app.get("/c", (q, s) => { s.send(3) })',
    "  res.send(2)",
    "})",
    "",
  ].join("\n")
  expect(hashes({ "app.js": src }).node).toEqual({
    "app.js#<module>": hashOwnText('const app = express()\napp.get("/a")\napp.get("/b")'),
    "app.js#<GET /a>": hashOwnText("(req, res) => { res.send(1) }"),
    "app.js#<GET /b>": hashOwnText('(req, res) => {\n  app.get("/c")\n  res.send(2)\n}'),
    "app.js#<GET /c>": hashOwnText("(q, s) => { s.send(3) }"),
  })
})

test("the body of a route handler is not part of the top-level code", () => {
  const app = (body: string) => ({ "server.js": `const express = require("express")\nconst app = express()\napp.get("/a", (req, res) => { ${body} })\n` })
  expect(changed(app("res.send(1)"), app("res.send(2)")).some((id) => id.endsWith("#<module>"))).toBe(false)
})
