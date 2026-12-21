import { renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { projectFingerprint } from "../../src/mcp/fingerprint.js"
import { IdHistory } from "../../src/mcp/history.js"
import { LiveIndex } from "../../src/mcp/live.js"
import { makeGraph } from "../core/helpers/graph.js"
import { tree } from "../core/helpers/tree.js"

test("the same scan rules drive the metadata pass and the parser", () => {
  const root = tree({ "a.ts": "", ".gitignore": "generated/\n", "generated/g.ts": "",
    "codegraph.config.json": '{"ignore":["vendor/**"]}', "vendor/a.ts": "", "tools/a.ts": "", "node_modules/mod.js": "" })
  const check = projectFingerprint(root, ["tools/**"])
  let fingerprint = check()
  for (const file of ["generated/g.ts", "vendor/a.ts", "tools/a.ts", "node_modules/mod.js"]) {
    writeFileSync(join(root, file), "ignored")
    expect(check()).toBe(fingerprint)
  }
  for (const [file, contents] of Object.entries({ "a.ts": "function f(){}", "package.json": "{}", "tsconfig.json": "{}",
    "jsconfig.json": "{}", "bun.lock": "", "package-lock.json": "", ".gitignore": "", "codegraph.config.json": "{}",
    "generated/g.ts": "now visible", "vendor/a.ts": "now visible" })) {
    writeFileSync(join(root, file), contents)
    expect(check(), file).not.toBe(fingerprint)
    fingerprint = check()
  }
  expect(projectFingerprint(root)()).not.toBe(fingerprint)
})

test("a mid-index edit retries once, then warns and never reuses a mixed graph", () => {
  const root = tree({ "a.ts": "a" })
  const path = join(root, "a.ts")
  let calls = 0
  const live = new LiveIndex({ root }, () => {
    const result = makeGraph({ nodes: [`a.ts#n${calls}`], edges: [] })
    if ([0, 2, 3].includes(calls++)) writeFileSync(path, "a".repeat(calls + 1))
    return result
  })
  const first = live.read()
  expect(first.index.nodeById.has("a.ts#n1")).toBe(true)
  expect(first.unsettled).toBeUndefined()
  expect(live.read()).toBe(first)
  writeFileSync(path, "next edit")
  const mixed = live.read()
  expect(mixed.unsettled).toBe(true)
  expect(calls).toBe(4)
  const last = live.read()
  expect(last.v).not.toBe(mixed.v)
  expect(last.unsettled).toBeUndefined()
  expect(calls).toBe(5)
})

test("one build for 100 reads, then an immediate same-size edit, invalid config and recovery", () => {
  const root = tree({ "a.ts": "export function a(){}" })
  const build = vi.fn(indexProject)
  const live = new LiveIndex({ root }, build)
  const first = live.read()
  live.delivered(first, [])
  for (let i = 1; i < 100; i++) expect(live.read().rebuilt).toBeUndefined()
  expect(build).toHaveBeenCalledTimes(1)
  writeFileSync(join(root, "a.ts"), "export function b(){}")
  const next = live.read()
  expect(next.index.nodeById.has("a.ts#b")).toBe(true)
  expect(next.v).not.toBe(first.v)
  expect(next.rebuilt).toBe(true)
  writeFileSync(join(root, "codegraph.config.json"), "{")
  expect(() => live.read()).toThrow(/codegraph.config.json/)
  writeFileSync(join(root, "codegraph.config.json"), "{}")
  expect(live.read().index.nodeById.has("a.ts#b")).toBe(true)
  expect(live.session?.graph).toBe(first.index.graph)
})

test("a changed main or paths setting rebuilds the actual edges and entry points", () => {
  const files = { "a.ts": "export function a(){}", "b.ts": "export function b(){}",
    "package.json": '{"main":"a.ts"}', "c.ts": "import { a } from '@src'; a()" }
  const root = tree(files)
  const live = new LiveIndex({ root })
  const first = live.read()
  expect(first.index.graph.entryPoints.some(e => e.nodes.includes("a.ts#a"))).toBe(true)
  writeFileSync(join(root, "package.json"), '{"main":"b.ts"}')
  const second = live.read()
  expect(second.index.graph.entryPoints.some(e => e.nodes.includes("b.ts#b"))).toBe(true)
  expect(second.index.inEdges.get("a.ts#a")).toBeUndefined()
  writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"paths":{"@src":["./a.ts"]}}}')
  expect(live.read().index.inEdges.get("a.ts#a")).toContainEqual(expect.objectContaining({ from: "c.ts#<module>" }))
})

test("moves resolve directly across multiple builds and become errors on deletion", () => {
  const root = tree({ "a.ts": "function read() {}" })
  const live = new LiveIndex({ root })
  live.read()
  renameSync(join(root, "a.ts"), join(root, "b.ts"))
  live.read()
  renameSync(join(root, "b.ts"), join(root, "c.ts"))
  const last = live.read()
  expect(live.history.resolve(last.index, "a.ts#read").move).toMatchObject({ id: "c.ts#read", movedFrom: "a.ts#read" })
  writeFileSync(join(root, "c.ts"), "function renamed() {}")
  expect(() => live.history.resolve(live.read().index, "a.ts#read")).toThrow(/rebuilt/)
})

test("a local extends file with a custom name invalidates the graph immediately", () => {
  const root = tree({ "tsconfig.json": '{"extends":"./options/base.json"}', "options/base.json": "{}",
    "a.ts": "export function a(){}", "b.ts": "import { a } from '@a'; a()" })
  const live = new LiveIndex({ root })
  const first = live.read()
  expect(first.index.inEdges.get("a.ts#a")).toBeUndefined()
  writeFileSync(join(root, "options/base.json"), '{"compilerOptions":{"paths":{"@a":["../a.ts"]}}}')
  const changed = live.read()
  expect(changed.v).not.toBe(first.v)
  expect(changed.index.inEdges.get("a.ts#a")).toContainEqual(expect.objectContaining({ from: "b.ts#<module>" }))
})

test("only the most recent 2,000 departed ids are remembered", () => {
  const history = new IdHistory()
  const many = Array.from({ length: 2_500 }, (_, i) => `f.ts#n${i}`)
  const empty = buildIndex(makeGraph({ nodes: [], edges: [] }))
  history.update(buildIndex(makeGraph({ nodes: many, edges: [] })), empty)
  expect(history.resolve(empty, many[499])).toEqual({ id: many[499] })
  expect(() => history.resolve(empty, many[500])).toThrow(/rebuilt/)
  expect(() => history.resolve(empty, many.at(-1)!)).toThrow(/rebuilt/)
})
