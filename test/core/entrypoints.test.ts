// test/core/entrypoints.test.ts
import ts from "typescript"
import { expect, test } from "vitest"
import { blastRadius, blastReport } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import type { EntryPointDetector } from "../../src/core/indexer/entrypoints/types.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { edgeList } from "./helpers/graph.js"
import { REPEATED_ROUTE, TILDE_ROUTE, TWO_LABELS } from "./helpers/projects.js"
import { tree } from "./helpers/tree.js"

test("scripts: bin, package scripts, shebang, bin folder, fallback, exclusions", () => {
  const g = indexProject(tree({
    "package.json": '{ "bin": { "tool": "cli/tool.js" }, "scripts": { "start": "node server.js", "seed": "tsx scripts/seed.ts --fast", "lint": "eslint ." } }',
    "cli/tool.js": "#!/usr/bin/env node\nmain()\nfunction main() {}\n",
    "server.js": "start()\nfunction start() {}\n",
    "scripts/seed.ts": "run()\nfunction run() {}\n",
    "bin/job.js": 'const shared = require("./shared.js")\nwork()\nfunction work() {}\n',
    "bin/shared.js": "module.exports = {}\n",
    "tools/she.js": "#!/usr/bin/env node\nconst a = 1\n",
    "lonely.js": "go()\nfunction go() {}\n",
    "consts.js": "export const A = 1\n",
    "vite.config.js": "export default define()\n",
    "lonely.test.js": "go()\n",
  }))
  expect(g.entryPoints.map((e) => e.id)).toEqual(["script:bin/job.js", "script:cli/tool.js", "script:lonely.js",
    "script:scripts/seed.ts", "script:server.js", "script:tools/she.js"])
  expect(g.entryPoints[1]).toEqual({ id: "script:cli/tool.js", kind: "script", label: "cli/tool.js",
    nodes: ["cli/tool.js#<module>"], detector: "scripts", file: "cli/tool.js", line: 1 })
  expect(g.stats.entryPoints).toEqual({ script: 6 })
})

test("package exports, with build output mapped to sources", () => {
  const g = indexProject(tree({
    "package.json": '{ "main": "dist/index.js", "exports": { ".": { "import": "./dist/index.js" }, "./extra": "./src/extra.ts" } }',
    "src/index.ts": 'export function parse() {}\nexport { helper } from "./helper"\nexport const VERSION = "1"\n',
    "src/helper.ts": "export function helper() {}\nexport function internal() {}\n",
    "src/extra.ts": "export default function extra() {}\n",
  }))
  expect(g.entryPoints.map((e) => e.id)).toEqual(["export:src/extra.ts#extra", "export:src/helper.ts#helper", "export:src/index.ts#parse"])
  expect(g.entryPoints[2]).toMatchObject({ kind: "export", label: "parse", nodes: ["src/index.ts#parse"], detector: "exports", file: "src/index.ts", line: 1 })
})

test("custom entry points from the config file", () => {
  const files = {
    "codegraph.config.json": '{ "entryPoints": [{ "file": "src/jobs/nightly.ts", "function": "run", "label": "ночная задача" }, { "file": "src/jobs/other.ts" }] }',
    "src/jobs/nightly.ts": "export function run() {}\n", "src/jobs/other.ts": "export const x = 1\n",
  }
  const g = indexProject(tree(files))
  expect(g.entryPoints).toMatchObject([
    { id: "custom:src/jobs/nightly.ts#run", kind: "custom", label: "ночная задача", nodes: ["src/jobs/nightly.ts#run"] },
    { id: "custom:src/jobs/other.ts", kind: "custom", label: "src/jobs/other.ts", nodes: ["src/jobs/other.ts#<module>"] },
  ])
  const bad = { ...files, "codegraph.config.json": '{ "entryPoints": [{ "file": "src/jobs/nightly.ts", "function": "nope" }] }' }
  expect(() => indexProject(tree(bad))).toThrow("src/jobs/nightly.ts#nope")
})

test("two config entries of one function keep an id each", () => {
  const g = indexProject(tree(TWO_LABELS))
  expect(g.entryPoints).toMatchObject([
    { id: "custom:job.ts#run", label: "nightly" },
    { id: "custom:job.ts#run~2", label: "manual" },
  ])
  expect(g.stats.entryPoints).toEqual({ custom: 2 })
  const index = buildIndex(g)
  const radius = blastRadius(index, ["job.ts#step"])
  expect(radius.summary.entryPoints).toBe(2)
  expect(blastReport(index, radius).entryPoints.map((e) => e.label)).toEqual(["nightly", "manual"])
})

test("entry point ids are unique", () => {
  for (const files of [TWO_LABELS, TILDE_ROUTE, REPEATED_ROUTE]) {
    const ids = indexProject(tree(files)).entryPoints.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
  }
  const shop = indexProject("test/fixtures/shop").entryPoints.map((e) => e.id)
  expect(new Set(shop).size).toBe(shop.length)
})

test("a detector may claim an anonymous handler before edges are collected", () => {
  const claim: EntryPointDetector = { name: "claim", detect(ctx) {
    const sf = ctx.bundle.sourceFile("app.js")
    let fn: ts.ArrowFunction | undefined
    const visit = (n: ts.Node): void => { if (ts.isArrowFunction(n)) fn = n; else ts.forEachChild(n, visit) }
    visit(sf)
    const node = ctx.table.claimAnonymous(fn!, "<job>")
    return [{ id: "custom:job", kind: "custom", label: "job", nodes: [node.id], detector: "claim", file: "app.js", line: 1 }]
  } }
  const g = indexProject(tree({ "app.js": 'register("job", () => { work() })\nfunction work() {}\n' }), { detectors: [claim] })
  expect(g.nodes.find((n) => n.name === "<job>")).toMatchObject({ id: "app.js#<job>", kind: "function", parent: "app.js#<module>" })
  expect(edgeList(g)).toEqual(["app.js#<job> -> app.js#work call sure"])
})

test("progress stages come in order", () => {
  const stages: string[] = []
  indexProject(tree({ "a.js": "" }), { onProgress: (s) => stages.push(s) })
  expect(stages).toEqual(["scan", "program", "nodes", "entrypoints", "edges"])
})

test("routes that share a handler stay separate; equal entry points are merged", () => {
  const a = { id: "route:GET /a", kind: "route" as const, label: "GET /a", nodes: ["a.js#h"], detector: "x", file: "a.js", line: 1 }
  const b = { ...a, id: "route:POST /a", label: "POST /a", line: 2 }
  const dup = { ...a, id: "route:GET /a#2", detector: "y" }
  const one: EntryPointDetector = { name: "x", detect: () => [b, a] }
  const two: EntryPointDetector = { name: "y", detect: () => [dup] }
  const g = indexProject(tree({ "a.js": "function h() {}\n" }), { detectors: [one, two] })
  expect(g.entryPoints).toEqual([a, b])
  expect(g.stats.entryPoints).toEqual({ route: 2 })
})

test("an exported class is one entry point that covers its methods; dual build output maps to sources", () => {
  const g = indexProject(tree({
    "package.json": '{ "exports": { ".": { "import": "./dist/index.mjs", "require": "./dist/index.cjs" }, "./x/*": "./dist/x/*.js" } }',
    "src/index.ts": "export class Parser { parse() {} static of() {} }\nexport const LIMIT = 1\n",
  }))
  expect(g.entryPoints).toEqual([{ id: "export:src/index.ts#Parser", kind: "export", label: "Parser",
    nodes: ["src/index.ts#Parser", "src/index.ts#Parser.parse", "src/index.ts#Parser.of"], detector: "exports", file: "src/index.ts", line: 1 }])
})

test("a broken package.json is ignored", () => {
  const g = indexProject(tree({ "package.json": "{ not json", "run.js": "go()\nfunction go() {}\n" }))
  expect(g.entryPoints.map((e) => e.id)).toEqual(["script:run.js"])
})

test("a package.json that starts with a byte order mark gives the same entry points", () => {
  const pkg = '{ "bin": { "tool": "cli/tool.js" }, "scripts": { "start": "node server.js" } }'
  const files = { "cli/tool.js": "function main() {}\n", "server.js": "function start() {}\n" }
  const plain = indexProject(tree({ "package.json": pkg, ...files }))
  const marked = indexProject(tree({ "package.json": String.fromCharCode(0xfeff) + pkg, ...files }))
  expect(plain.entryPoints.map((e) => e.id)).toEqual(["script:cli/tool.js", "script:server.js"])
  expect(marked.entryPoints).toEqual(plain.entryPoints)
})

const scripts = (files: Record<string, string>) =>
  indexProject(tree(files)).entryPoints.filter((e) => e.kind === "script").map((e) => e.label)

test("a script stays an entry point when another file takes only a type from it", () => {
  expect(scripts({
    "scripts/job.ts": "export interface Job { id: string }\nexport function run() {}\nrun()\n",
    "src/use.ts": 'import type { Job } from "../scripts/job"\nexport const j: Job = { id: "1" }\n',
    "src/also.ts": 'import { type Job } from "../scripts/job"\nexport const k: Job = { id: "2" }\n',
  })).toEqual(["scripts/job.ts"])
})

test("a file of types in a scripts folder does not become a script because its imports are type-only", () => {
  expect(scripts({
    "scripts/types.ts": "export interface Job { id: string }\n",
    "src/use.ts": 'import type { Job } from "../scripts/types"\nexport const j: Job = { id: "1" }\n',
  })).toEqual([])
})

test("a file that runs code and gives a value to another file is not a script", () => {
  expect(scripts({
    "src/setup.ts": "export const ready = init()\nfunction init() { return true }\n",
    "src/use.ts": 'import { ready } from "./setup"\nexport const r = ready\n',
  })).toEqual([])
})
