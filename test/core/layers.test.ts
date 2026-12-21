import { expect, test } from "vitest"
import { LayerConfigError, layerBreaches, layerSizes, parseLayers } from "../../src/core/changes/layers.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { readLayerRules } from "../../src/core/indexer/projectConfig.js"
import { diskView } from "../../src/core/view/disk.js"
import { makeGraph } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const RULES = [
  { name: "ui", files: ["src/ui/**", "src/pages/**"], mayUse: ["services"] },
  { name: "services", files: ["src/services/**"], mayUse: ["db"] },
  { name: "db", files: ["src/db/**"], packages: ["pg", "@prisma/*"] },
]
const refused = (raw: unknown) => { try { parseLayers(raw); return "accepted" } catch (e) { const x = e as LayerConfigError; return `${x.layer}|${x.field}|${x.message}` } }

test("rules are read with their defaults; no rules is null", () => {
  expect(parseLayers(undefined)).toBeNull()
  expect(parseLayers(RULES)).toEqual([
    { name: "ui", files: ["src/ui/**", "src/pages/**"], mayUse: ["services"], packages: [] },
    { name: "services", files: ["src/services/**"], mayUse: ["db"], packages: [] },
    { name: "db", files: ["src/db/**"], mayUse: [], packages: ["pg", "@prisma/*"] },
  ])
})

test("a mistake in the rules names the layer and the field", () => {
  expect(refused("x")).toBe('|layers|codegraph.config.json: "layers" must be a list of layers.')
  expect(refused([RULES[2], { files: ["a/**"] }])).toBe('#2|name|codegraph.config.json: layer 2 has no "name".')
  expect(refused([RULES[2], RULES[2]])).toBe('db|name|codegraph.config.json: two layers are named "db".')
  expect(refused([{ name: "ui", files: ["a/**"], mayUse: "db" }])).toBe('ui|mayUse|codegraph.config.json: "mayUse" of layer "ui" must be a list of strings.')
  expect(refused([{ name: "ui" }])).toBe('ui|files|codegraph.config.json: layer "ui" has neither "files" nor "packages".')
  expect(refused([{ name: "ui", files: ["a/**"], mayUse: ["service"] }])).toBe('ui|mayUse|codegraph.config.json: layer "ui" names an unknown layer "service" in "mayUse".')
})

test("the indexer validates its own masks and leaves layer validation to the commands that use the rules", () => {
  const badMask = tree({ "codegraph.config.json": '{ "ignore": [7, "skip/**"], "layers": [{ "name": "ui" }] }' })
  expect(() => indexProject(badMask)).toThrow(/ignore must be an array of non-empty strings/)
  expect(() => readLayerRules(diskView(badMask))).toThrowError(expect.objectContaining({ layer: "ui", field: "files" }))
  const root = tree({ "codegraph.config.json": '{ "ignore": ["skip/**"], "layers": [{ "name": "ui" }] }', "a.js": "function a() {}\n", "skip/b.js": "function b() {}\n" })
  expect(indexProject(root).files.map((f) => f.path)).toEqual(["a.js"])
  expect(() => readLayerRules(diskView(root))).toThrowError(expect.objectContaining({ layer: "ui", field: "files" }))
  expect(readLayerRules(diskView(tree({ "a.js": "" })))).toBeNull()
})

const APP = {
  "package.json": '{ "type": "module" }',
  "src/db/users.ts": 'import pg from "pg"\nexport function findAll() { return pg }\n',
  "src/services/user.ts": 'import { findAll } from "../db/users"\nexport function listUsers() { return findAll() }\n',
  "src/services/index.ts": 'export { findAll } from "../db/users"\n',
  "src/ui/list.ts": 'import { listUsers } from "../services/user"\nexport function show() { return listUsers() }\n',
  "src/free/util.ts": 'import { findAll } from "../db/users"\nexport function util() { return findAll() }\n',
}
const breaches = (files: Record<string, string>) => layerBreaches(indexProject(tree(files)), parseLayers(RULES)!)

test("allowed uses give nothing: a layer and the one it may use, a file in no layer", () => {
  expect(breaches(APP)).toEqual([])
})

test("a direct import of a forbidden layer", () => {
  expect(breaches({ ...APP, "src/ui/direct.ts": 'import { findAll } from "../db/users"\nexport function direct() { return findAll() }\n' })).toEqual([
    { fromLayer: "ui", toLayer: "db", from: "src/ui/direct.ts", to: "src/db/users.ts", lines: [1],
      edges: [{ from: "src/ui/direct.ts#direct", to: "src/db/users.ts#findAll", line: 2 }] }])
})

test("an import of a package another layer owns", () => {
  expect(breaches({ ...APP, "src/ui/raw.ts": 'import { Client } from "@prisma/client"\nexport const c = Client\n' })).toEqual([
    { fromLayer: "ui", toLayer: "db", from: "src/ui/raw.ts", package: "@prisma/client", lines: [1], edges: [] }])
})

test("a call that reaches a forbidden layer through a file of re-exports", () => {
  expect(breaches({ ...APP, "src/ui/via.ts": 'import { findAll } from "../services/index"\nexport function via() { return findAll() }\n' })).toEqual([
    { fromLayer: "ui", toLayer: "db", from: "src/ui/via.ts", to: "src/db/users.ts", lines: [],
      edges: [{ from: "src/ui/via.ts#via", to: "src/db/users.ts#findAll", line: 2 }] }])
})

test("an import of a type alone is not a use; the wrong direction is one", () => {
  expect(breaches({ ...APP, "src/db/types.ts": "export interface User { id: string }\n",
    "src/ui/typed.ts": 'import type { User } from "../db/types"\nexport const u: User = { id: "1" }\n' })).toEqual([])
  expect(breaches({ ...APP, "src/db/back.ts": 'import { listUsers } from "../services/user"\nexport function back() { return listUsers() }\n' }))
    .toMatchObject([{ fromLayer: "db", toLayer: "services", from: "src/db/back.ts", to: "src/services/user.ts" }])
})

test("how many files each layer holds", () => {
  expect(layerSizes(indexProject(tree(APP)), parseLayers(RULES)!)).toEqual([{ name: "ui", files: 1 }, { name: "services", files: 2 }, { name: "db", files: 1 }])
})

test("the first mask wins for files and packages, even for a layer owning only packages", () => {
  const rules = parseLayers([
    { name: "views", files: ["src/ui/**"] }, { name: "storage", packages: ["pg"] },
    { name: "all", files: ["src/**"], packages: ["*"] },
  ])!
  const graph = makeGraph({
    nodes: ["src/ui/a.ts#go", "src/b.ts#run"], edges: [["src/ui/a.ts#go", "src/b.ts#run", "call", "unsure"]],
    packageImports: [{ file: "src/ui/a.ts", package: "pg", line: 2 }, { file: "src/ui/a.ts", package: "pg", line: 3 },
      { file: "src/b.ts", package: "pg", line: 4, typeOnly: true }],
    imports: [{ from: "src/b.ts", to: "src/ui/a.ts", line: 5, lazy: true }],
  })
  expect(layerBreaches(graph, rules)).toEqual([
    { fromLayer: "all", toLayer: "views", from: "src/b.ts", to: "src/ui/a.ts", lines: [5], edges: [] },
    { fromLayer: "views", toLayer: "storage", from: "src/ui/a.ts", package: "pg", lines: [2, 3], edges: [] },
  ])
  expect(layerSizes(graph, rules)).toEqual([{ name: "views", files: 1 }, { name: "storage", files: 0 }, { name: "all", files: 1 }])
})

test("the rules reader accepts a BOM and reports malformed JSON the same way as the indexer", () => {
  const root = tree({ "codegraph.config.json": "\ufeff" + JSON.stringify({ layers: RULES }) })
  expect(readLayerRules(diskView(root))).toEqual(parseLayers(RULES))
  expect(() => readLayerRules(diskView(tree({ "codegraph.config.json": "{" })))).toThrow("codegraph.config.json")
  for (const invalid of [null, [null], [{ name: "ui", files: [4] }], [{ name: "db", packages: null }]]) {
    expect(() => parseLayers(invalid)).toThrow(LayerConfigError)
  }
})
