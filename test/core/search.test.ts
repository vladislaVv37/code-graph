import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { resolveQuery, search } from "../../src/core/graph/search.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { makeGraph } from "./helpers/graph.js"
import { TWO_LABELS, TWO_ROUTES } from "./helpers/projects.js"
import { tree } from "./helpers/tree.js"

const S = makeGraph({
  nodes: ["src/user.ts#UserService.create", "src/user.ts#createUser", "src/api.ts#recreate", "src/api.ts#<module>"],
  edges: [],
  entryPoints: [{ id: "route:GET /api/users", kind: "route", nodes: ["src/api.ts#recreate"] }],
})
const ix = buildIndex(S)
const hits = (q: string) => search(ix, q).map((h) => `${h.type}:${h.id}`)

test("exact match ignores case", () => expect(hits("createuser")[0]).toBe("node:src/user.ts#createUser"))
test("order: exact, prefix, substring", () =>
  expect(hits("create")).toEqual(["node:src/user.ts#UserService.create", "node:src/user.ts#createUser", "node:src/api.ts#recreate"]))
test("route path finds the entry point", () => expect(hits("/api/users")[0]).toBe("entry:route:GET /api/users"))
test("file path", () => expect(hits("user.ts")).toContain("file:src/user.ts"))
test("subsequence", () => expect(hits("crusr")).toEqual(["node:src/user.ts#createUser"]))
test("empty query and module nodes give nothing", () => { expect(hits("")).toEqual([]); expect(hits("<module>")).toEqual([]) })
test("limit", () => expect(search(ix, "e", 2)).toHaveLength(2))

test("browser search accepts a pasted entry id or a location without flooding ordinary name searches", () => {
  const id = "route:GET /api/users"
  expect(hits(id)).toEqual(["entry:" + id])
  expect(hits("src\\api.ts:1")).toContain("entry:" + id)
  expect(hits("api.ts:1")).toContain("node:src/api.ts#recreate")
  expect(hits("src/user.ts#createUser")).toEqual(["node:src/user.ts#createUser"])
  expect(hits("user.ts")).toEqual(["file:src/user.ts"])
})

test("resolveQuery", () => {
  expect(resolveQuery(ix, "src/user.ts#createUser")).toEqual({ status: "found", targets: ["src/user.ts#createUser"] })
  expect(resolveQuery(ix, "createUser")).toEqual({ status: "found", targets: ["src/user.ts#createUser"] })
  expect(resolveQuery(ix, "create")).toEqual({ status: "found", targets: ["src/user.ts#UserService.create"] })
  expect(resolveQuery(ix, "GET /api/users")).toEqual({ status: "found", targets: ["src/api.ts#recreate"] })
  expect(resolveQuery(ix, "nope")).toEqual({ status: "not-found" })
  const two = buildIndex(makeGraph({ nodes: ["a.js#total", "b.js#total"], edges: [] }))
  expect(resolveQuery(two, "total")).toMatchObject({ status: "ambiguous", candidates: [{ id: "a.js#total" }, { id: "b.js#total" }] })
})

const indexOf = (files: Record<string, string>) => buildIndex(indexProject(tree(files)))

test("a label shared by two routes is ambiguous", () => {
  const routes = indexOf(TWO_ROUTES)
  expect(resolveQuery(routes, "GET /users")).toMatchObject({ status: "ambiguous", candidates: [
    { type: "entry", id: "route:GET /users" },
    { type: "entry", id: "route:GET /users~2" },
  ] })
  expect(resolveQuery(routes, "route:GET /users~2")).toEqual({ status: "found", targets: ["server.js#second"] })
})

test("a function with the name of an exported one is offered too", () => {
  const lib = indexOf({
    "package.json": '{ "main": "index.js" }',
    "index.js": "export function parse() {}\n",
    "other.js": "function parse() {}\n",
  })
  const res = resolveQuery(lib, "parse")
  expect(res.status).toBe("ambiguous")
  expect(res.status === "ambiguous" && res.candidates.map(({ type, id }) => ({ type, id }))).toEqual([
    { type: "node", id: "index.js#parse" },
    { type: "node", id: "other.js#parse" },
  ])
})

test("the name of an exported class gives the class and its methods", () => {
  const lib = indexOf({ "package.json": '{ "main": "index.js" }', "index.js": "export class Parser { run() {} }\n" })
  expect(resolveQuery(lib, "Parser")).toEqual({ status: "found", targets: ["index.js#Parser", "index.js#Parser.run"] })
})

test("a label that is also the name of a function", () => {
  const jobs = indexOf({
    "jobs.ts": "export function a() {}\nexport function b() {}\nexport function job() {}\n",
    "codegraph.config.json": JSON.stringify({ entryPoints: [
      { file: "jobs.ts", function: "b", label: "job" },
      { file: "jobs.ts", function: "a", label: "job" },
    ] }),
  })
  const res = resolveQuery(jobs, "job")
  expect(res.status).toBe("ambiguous")
  expect(res.status === "ambiguous" && res.candidates.map(({ type, id }) => ({ type, id }))).toEqual([
    { type: "node", id: "jobs.ts#job" },
    { type: "entry", id: "custom:jobs.ts#a" },
    { type: "entry", id: "custom:jobs.ts#b" },
  ])
})

test("two labels of one function", () => {
  const job = indexOf(TWO_LABELS)
  expect(resolveQuery(job, "nightly")).toEqual({ status: "found", targets: ["job.ts#run"] })
  expect(resolveQuery(job, "manual")).toEqual({ status: "found", targets: ["job.ts#run"] })
})
