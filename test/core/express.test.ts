// test/core/express.test.ts
import { expect, test } from "vitest"
import { blastRadius, blastReport } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import type { Graph } from "../../src/core/model.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { edgeList } from "./helpers/graph.js"
import { REPEATED_ROUTE, TILDE_ROUTE } from "./helpers/projects.js"
import { tree } from "./helpers/tree.js"

const routesOf = (g: Graph) =>
  g.entryPoints.filter((e) => e.kind === "route").map(({ id, label, nodes }) => ({ id, label, nodes }))

const APP = {
  "app.js": `const express = require("express")
const asyncHandler = require("express-async-handler")
const users = require("./routes/users")
const { auth } = require("./mw")
const app = express()
app.use("/api", users)
app.get("/health", (req, res) => { ping() })
app.post("/login", auth, asyncHandler(async (req, res) => { check() }))
function ping() {}
function check() {}
cache.get("/key")
app.listen(3000)
`,
  "routes/users.js": `const router = require("express").Router()
const ctrl = require("../ctrl")
router.get("/users", ctrl.list)
router.route("/users/:id").get(ctrl.one).delete(ctrl.remove)
module.exports = router
`,
  "ctrl.js": `exports.list = function list(req, res) {}
exports.one = (req, res) => {}
exports.remove = guard((req, res) => {})
`,
  "mw.js": "exports.auth = function auth(req, res, next) {}\n",
}

test("routes with named, inline, wrapped and middleware handlers", () => {
  const g = indexProject(tree(APP))
  const routes = g.entryPoints.filter((e) => e.kind === "route")
  expect(routes.map((e) => [e.id, e.nodes])).toEqual([
    ["route:DELETE /api/users/:id", ["ctrl.js#remove"]],
    ["route:GET /api/users", ["ctrl.js#list"]],
    ["route:GET /api/users/:id", ["ctrl.js#one"]],
    ["route:GET /health", ["app.js#<GET /health>"]],
    ["route:POST /login", ["mw.js#auth", "app.js#<POST /login>"]],
  ])
  expect(routes[3]).toMatchObject({ label: "GET /health", detector: "express", file: "app.js", line: 7, meta: { method: "GET", path: "/health" } })
  expect(edgeList(g)).toEqual(expect.arrayContaining([
    "app.js#<GET /health> -> app.js#ping call sure",
    "app.js#<POST /login> -> app.js#check call sure",
  ]))
})

test("ES module router with default export keeps the mount prefix", () => {
  const g = indexProject(tree({
    "package.json": '{ "type": "module" }',
    "app.js": 'import express from "express"\nimport items from "./items.js"\nconst app = express()\napp.use("/shop", items)\n',
    "items.js": 'import { Router } from "express"\nconst router = Router()\nrouter.get("/items", (req, res) => {})\nexport default router\n',
  }))
  expect(g.entryPoints.filter((e) => e.kind === "route").map((e) => e.id)).toEqual(["route:GET /shop/items"])
})

test("nested mounts, a require written in place, bound methods, arrays and project middleware factories", () => {
  const g = indexProject(tree({
    "server.js": 'const express = require("express")\nconst app = express()\napp.use("/api", require("./api"))\napp.listen(3000)\n',
    "api.js": `const { Router } = require("express")
const { wrap, allow } = require("./mw")
const Ctrl = require("./ctrl")
const ctrl = new Ctrl()
const router = Router()
const admin = Router()
router.use("/admin", admin)
router.get("/", ctrl.index.bind(ctrl))
admin.post("/users", [allow("root"), wrap(async (req, res) => { save() })])
function save() {}
module.exports = router
`,
    "mw.js": `exports.wrap = (fn) => (req, res, next) => fn(req, res).catch(next)
exports.allow = function allow(role) { return (req, res, next) => next() }
`,
    "ctrl.js": "class Ctrl { index(req, res) {} }\nmodule.exports = Ctrl\n",
  }))
  const routes = g.entryPoints.filter((e) => e.kind === "route")
  expect(routes.map((e) => [e.id, e.nodes])).toEqual([
    ["route:GET /api", ["ctrl.js#Ctrl.index"]],
    ["route:POST /api/admin/users", ["mw.js#allow", "mw.js#wrap", "api.js#<POST /api/admin/users>"]],
  ])
  expect(routes[1]).toMatchObject({ file: "api.js", line: 9, meta: { method: "POST", path: "/api/admin/users" } })
  expect(edgeList(g)).toEqual(expect.arrayContaining(["api.js#<POST /api/admin/users> -> api.js#save call sure"]))
})

test("a route path that ends in ~2 keeps its own id", () => {
  const g = indexProject(tree(TILDE_ROUTE))
  expect(routesOf(g)).toEqual([
    { id: "route:GET /users", label: "GET /users", nodes: ["server.js#first"] },
    { id: "route:GET /users~2", label: "GET /users~2", nodes: ["server.js#tilde"] },
    { id: "route:GET /users~3", label: "GET /users", nodes: ["server.js#second"] },
  ])
  const index = buildIndex(g)
  const labels = blastReport(index, blastRadius(index, ["server.js#second"])).entryPoints.map((e) => e.label)
  expect(labels).toContain("GET /users")
  expect(labels).not.toContain("GET /users~2")
})

test("a repeated route is numbered after the merge", () => {
  expect(routesOf(indexProject(tree(REPEATED_ROUTE))).map((e) => e.id)).toEqual(["route:GET /users", "route:GET /users~2"])
})

test("the express detector does not read test files: neither their routes nor their mounts count", () => {
  const g = indexProject(tree({
    "app.js": 'const express = require("express")\nconst app = express()\napp.get("/real", (req, res) => {})\napp.use("/v1", require("./routes"))\n',
    "routes.js": 'const router = require("express").Router()\nrouter.get("/users", (req, res) => {})\nmodule.exports = router\n',
    "test/app.test.js": 'const express = require("express")\nconst app = express()\napp.get("/fake", (req, res) => { helper() })\napp.use("/t", require("../routes"))\nfunction helper() {}\n',
  }))
  expect(g.entryPoints.filter((e) => e.kind === "route").map((e) => e.id)).toEqual(["route:GET /real", "route:GET /v1/users"])
  expect(g.nodes.some((n) => n.name === "<GET /fake>")).toBe(false)
  expect(edgeList(g)).toContain("test/app.test.js#<module> -> test/app.test.js#helper call sure")
})
