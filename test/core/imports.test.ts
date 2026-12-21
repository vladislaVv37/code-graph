import { expect, test } from "vitest"
import { blastRadius } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { filesThatRun, packageName } from "../../src/core/indexer/imports.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { edgeList } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const lazyProject = () => tree({
  "package.json": '{ "type": "module" }',
  "boot.js": "init()\nexport function init() {}\n",
  "app.js": 'export function report() { return import("./boot.js") }\nexport function ping() {}\n',
  "both.js": 'import "./boot.js"; export function later() { return import("./boot.js") }\n',
  "two.js": 'export const a = () => import("./boot.js"); export const b = () => require("./boot.js")\n',
})

test("a file loaded inside a function is loaded by that function", () => {
  expect(edgeList(indexProject(lazyProject())).filter((e) => e.includes(" import "))).toEqual([
    "app.js#report -> boot.js#<module> import sure",
    "both.js#<module> -> boot.js#<module> import sure",
    "both.js#later -> boot.js#<module> import sure",
    "two.js#a -> boot.js#<module> import sure",
    "two.js#b -> boot.js#<module> import sure",
  ])
})

test("a function that loads nothing does not reach what the loaded file runs", () => {
  const up = blastRadius(buildIndex(indexProject(lazyProject())), ["boot.js#init"]).upstream.map((n) => n.id)
  expect(up).toContain("app.js#report")
  expect(up).not.toContain("app.js#ping")
  expect(up).not.toContain("app.js#<module>")
})

test("the graph lists every import between files, the lazy ones marked", () => {
  expect(indexProject(lazyProject()).imports).toEqual([
    { from: "app.js", to: "boot.js", line: 1, lazy: true },
    { from: "both.js", to: "boot.js", line: 1 },
    { from: "two.js", to: "boot.js", line: 1, lazy: true },
  ])
})

test("an import whose every name is marked `type` is type-only unless verbatimModuleSyntax is on", () => {
  const files = {
    "types.ts": "export interface Job { id: string }\nexport const x = 1\n",
    "a.ts": 'import { type Job } from "./types"\nexport const j: Job = { id: "1" }\n',
    "b.ts": 'import { type Job, x } from "./types"\nexport const k: Job = { id: String(x) }\n',
    "c.ts": 'export { type Job } from "./types"\n',
    "d.ts": 'import type { Job } from "./types"\nexport type D = Job\n',
  }
  const typeOnly = (root: string) => Object.fromEntries(indexProject(root).imports.map((i) => [i.from, i.typeOnly ?? false]))
  expect(typeOnly(tree(files))).toEqual({ "a.ts": true, "b.ts": false, "c.ts": true, "d.ts": true })
  const verbatim = { ...files, "tsconfig.json": '{ "compilerOptions": { "verbatimModuleSyntax": true, "module": "esnext", "moduleResolution": "bundler" } }' }
  expect(typeOnly(tree(verbatim))).toEqual({ "a.ts": false, "b.ts": false, "c.ts": false, "d.ts": true })
})

test("an inline type import gives no execution edge to a file with side effects", () => {
  const files = {
    "main.ts": 'import { type Item } from "./setup"\nexport type Result = Item\n',
    "setup.ts": "export interface Item {}\nstart()\nfunction start() {}\n",
  }
  const imports = (root: string) => indexProject(root).edges.filter(e => e.kind === "import").map(e => e.from)
  expect(imports(tree(files))).toEqual([])
  expect(imports(tree({ ...files, "tsconfig.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}' }))).toEqual(["main.ts#<module>"])
})

test("the graph lists the packages and built-in modules every file imports", () => {
  const graph = indexProject(tree({
    "a.ts": 'import pg from "pg"\nimport { readFileSync } from "fs"\nimport type { X } from "@prisma/client/runtime"\nconst k = require("knex/lib/x")\nexport const use = [pg, readFileSync, k]\n',
    "b.js": 'import("node:fs/promises")\n',
  }))
  expect(graph.packageImports).toEqual([
    { file: "a.ts", package: "pg", line: 1 },
    { file: "a.ts", package: "node:fs", line: 2 },
    { file: "a.ts", package: "@prisma/client", line: 3, typeOnly: true },
    { file: "a.ts", package: "knex", line: 4 },
    { file: "b.js", package: "node:fs", line: 1 },
  ])
  expect(["pg/lib/x", "@a/b/c", "@a/b", "fs/promises", "node:path"].map(packageName)).toEqual(["pg", "@a/b", "@a/b", "node:fs", "node:path"])
})

test("a file of the project reached through an alias is not a package", () => {
  const graph = indexProject(tree({
    "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] }, "resolveJsonModule": true, "module": "esnext", "moduleResolution": "bundler" } }',
    "src/data.json": '{ "a": 1 }\n',
    "src/types.d.ts": "export interface T { id: string }\n",
    "src/main.ts": 'import data from "@/data.json"\nimport rel from "./data.json"\nimport type { T } from "@/types"\nimport pg from "pg"\nexport const use: [unknown, unknown, T | null, unknown] = [data, rel, null, pg]\n',
  }))
  expect(graph.packageImports).toEqual([{ file: "src/main.ts", package: "pg", line: 4 }])
})

const chain = (n: number, name: (i: number) => string) =>
  Array.from({ length: n - 1 }, (_, i) => ({ from: name(i), to: name(i + 1) }))

test("which files run code is found in a number of steps that grows with the size, in any order of the files", () => {
  for (const n of [1000, 2000, 5000]) {
    const forward = filesThatRun([`f${n - 1}`], chain(n, (i) => `f${i}`))
    const backward = filesThatRun([`f0`], chain(n, (i) => `f${n - 1 - i}`))
    expect([forward.runs.size, backward.runs.size]).toEqual([n, n])
    expect(forward.steps).toBeLessThanOrEqual(3 * n)
    expect(backward.steps).toBeLessThanOrEqual(3 * n)
  }
  const ring = Array.from({ length: 50 }, (_, i) => ({ from: `r${i}`, to: `r${(i + 1) % 50}` }))
  expect(filesThatRun(["r7"], ring).runs.size).toBe(50)
  expect(filesThatRun([], ring).runs.size).toBe(0)
})

test("a chain of 600 files gives the same import edges whichever way the files are numbered", { timeout: 120_000 }, () => {
  const pad = (i: number) => String(i).padStart(4, "0")
  const build = (name: (i: number) => string) => {
    const files: Record<string, string> = { "package.json": '{ "type": "module" }' }
    for (let i = 0; i < 600; i++) files[`${name(i)}.js`] = i === 599 ? "console.log(1)\n" : `import "./${name(i + 1)}.js"\n`
    return indexProject(tree(files)).edges.filter((e) => e.kind === "import").length
  }
  expect(build((i) => `f${pad(i)}`)).toBe(599)
  expect(build((i) => `f${pad(599 - i)}`)).toBe(599)
})

test("a ring of 50 files links all of them when one runs code and none when none does", () => {
  const ring = (code: string) => {
    const files: Record<string, string> = { "package.json": '{ "type": "module" }' }
    for (let i = 0; i < 50; i++) files[`r${i}.js`] = `import "./r${(i + 1) % 50}.js"\n${i === 7 ? code : ""}`
    return indexProject(tree(files)).edges.filter((e) => e.kind === "import").length
  }
  expect(ring("console.log(1)\n")).toBe(50)
  expect(ring("")).toBe(0)
})
