import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { BaseError, baseErrorText, listBases, loadBase, resolveBaseArg, warningTexts, type BaseContext } from "../../src/core/bases.js"
import { baseId, parseBaseId } from "../../src/core/changes/baseId.js"
import { mismatch } from "../../src/core/changes/mismatch.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { Graph } from "../../src/core/model.js"
import { listSnapshots, saveSnapshot } from "../../src/core/snapshots/store.js"
import { messages as m } from "../../src/i18n/index.js"
import { makeGraph } from "./helpers/graph.js"
import { isolateGit, repo } from "./helpers/repo.js"
import { tree } from "./helpers/tree.js"

isolateGit()
beforeEach(() => { vi.stubEnv("CODEGRAPH_HOME", tree({})) })
afterEach(() => { vi.useRealTimers() })

test("an id names one of four kinds and nothing else", () => {
  const h = "a".repeat(40)
  expect(baseId({ kind: "git", commit: h, label: "HEAD", subject: "s" })).toBe(`git:${h}`)
  expect(baseId({ kind: "snapshot", id: "1766312345678-before", name: "before", savedAt: "" })).toBe("snapshot:1766312345678-before")
  expect(baseId({ kind: "session", startedAt: "" })).toBe("session")
  expect(parseBaseId(`git:${h}`)).toEqual({ kind: "git", commit: h })
  expect(parseBaseId("file:/x/old.json")).toEqual({ kind: "file", path: "/x/old.json" })
  expect(["git:HEAD", "git:" + "g".repeat(40), "snapshot:../../x", "snapshot:12-a", "sessions", "", "HEAD"].map(parseBaseId)).toEqual(Array(7).fill(null))
})

test("two graphs are comparable when the tool, the compiler and what was given from outside are the same", () => {
  const g = makeGraph({ nodes: ["a.js#f"], edges: [] })
  expect(mismatch(g, { ...g, generatedAt: "later", root: "/other" })).toBeNull()
  expect(mismatch({ ...g, tool: { ...g.tool, version: "0.0.9" } }, g)).toEqual({ what: "tool", earlier: "0.0.9", current: g.tool.version })
  expect(mismatch({ ...g, analysis: { ignore: ["x/**"], detectors: [] } }, g)).toMatchObject({ what: "ignore", earlier: "x/**", current: "" })
  const masks = (ignore: string[]): Graph => ({ ...g, analysis: { ignore, detectors: [] } })
  expect(mismatch(masks(["b/**", "a/**", "b/**"]), masks(["a/**", "b/**"]))).toBeNull()   // the same set of masks, given in another order and twice
  expect(mismatch(masks(["b/**", "a/**"]), masks(["c/**", "a/**"]))).toEqual({ what: "ignore", earlier: "a/**, b/**", current: "a/**, c/**" })
  expect(mismatch({ ...g, analysis: { ignore: [], detectors: ["routes", "scripts"] } }, { ...g, analysis: { ignore: [], detectors: ["scripts", "routes"] } }))
    .toEqual({ what: "detectors", earlier: "routes, scripts", current: "scripts, routes" })
  for (const schemaVersion of [1, 2, 3]) {
    expect(mismatch({ ...g, schemaVersion } as Graph, g)).toMatchObject({ what: "schema", earlier: String(schemaVersion), current: "4" })
  }
  expect(mismatch({ ...g, settings: { effects: [], trailIgnore: ["a.js"] } }, g)).toBeNull()
})

test("in a repository: HEAD, the commits before it, then the snapshots; the default follows the rules", () => {
  const r = repo({ "a.js": "function a() { return 1 }\n" })
  r.write({ "a.js": "function a() { return 2 }\n" }); const second = r.commit("Second")
  saveSnapshot(r.root, indexProject(r.root), "kept")
  const clean = listBases(r.root)
  expect(clean.options.map((o) => o.info.kind === "git" ? o.info.label : o.info.kind)).toEqual(["HEAD", expect.stringMatching(/^[0-9a-f]{7} First$/), "snapshot"])
  expect(clean.options.find((o) => o.id === clean.default)?.info).toMatchObject({ kind: "git", subject: "First", why: "last-commit" })
  r.write({ "a.js": "function a() { return 3 }\n" })
  const dirty = listBases(r.root, { startedAt: "2026-12-21T10:00:00.000Z" })
  expect(dirty.default).toBe(`git:${second}`)
  expect(dirty.options.at(-1)).toEqual({ id: "session", info: { kind: "session", startedAt: "2026-12-21T10:00:00.000Z" } })
})

test("outside a repository: the newest snapshot, else the session, else nothing", () => {
  const root = tree({ "a.js": "function a() {}\n" })
  expect(listBases(root)).toEqual({ options: [], default: null })
  expect(listBases(root, { startedAt: "t" }).default).toBe("session")
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 0)); saveSnapshot(root, indexProject(root), "old")
  vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 5)); const newer = saveSnapshot(root, indexProject(root), "new")
  vi.useRealTimers()
  expect(listBases(root, { startedAt: "t" }).default).toBe(`snapshot:${newer.id}`)
})

test("a commit, a snapshot, the session and a graph file load as earlier states", () => {
  const r = repo({ "a.js": "function a() { return 1 }\n" })
  const first = r.git("rev-parse", "HEAD"), before = indexProject(r.root)
  const snap = saveSnapshot(r.root, before, "before")
  const file = join(tree({}), "old.json"); writeFileSync(file, JSON.stringify(before))
  r.write({ "a.js": "function a() { return 2 }\n" })
  const context = { current: indexProject(r.root), session: { graph: before, startedAt: "t" } }
  const hashes = (id: string) => loadBase(r.root, id, context).graph.nodes.map((n) => n.hash)
  const expected = before.nodes.map((n) => n.hash)
  expect([hashes(`git:${first}`), hashes(`snapshot:${snap.id}`), hashes("session"), hashes(`file:${file}`)]).toEqual([expected, expected, expected, expected])
  expect(loadBase(r.root, `git:${first}`, context)).toMatchObject({ info: { kind: "git", label: "HEAD", subject: "First", why: "uncommitted" }, view: expect.anything() })
  expect(loadBase(r.root, `snapshot:${snap.id}`, context)).toMatchObject({ info: { kind: "snapshot", name: "before" }, view: null, warnings: [] })
})

test("what is not there is 'not-found'; a graph of another version is 'not-comparable' and says what differs", () => {
  const root = tree({ "a.js": "function a() {}\n" }), current = indexProject(root)
  const code = (id: string, context: BaseContext = { current }) => { try { loadBase(root, id, context); return "loaded" } catch (e) { return (e as BaseError).code } }
  expect([code("git:" + "a".repeat(40)), code("snapshot:1766312345678-nope"), code("session"), code("file:" + join(root, "none.json")), code("nonsense")]).toEqual(Array(5).fill("not-found"))
  const old = join(tree({}), "old.json"); writeFileSync(old, JSON.stringify({ ...current, tool: { ...current.tool, version: "0.0.1" } }))
  let thrown: unknown
  try { loadBase(root, `file:${old}`, { current }) } catch (e) { thrown = e }
  expect(thrown).toMatchObject({ code: "not-comparable", mismatch: { what: "tool", earlier: "0.0.1" } })
  expect(baseErrorText(thrown as BaseError, m)).toBe(`That graph was made by codegraph 0.0.1; this is codegraph ${current.tool.version}. Two versions give different graphs for the same code. Make a new snapshot.`)
  saveSnapshot(root, indexProject(root, { ignore: ["x/**"] }), "masked")
  expect(code(`snapshot:${listSnapshots(root)[0].id}`)).toBe("not-comparable")
})

test("--base: a .json file first, then snapshot:<name>, then a revision, then a snapshot name", () => {
  const r = repo({ "a.js": "function a() {}\n" })
  const head = r.git("rev-parse", "HEAD"), graph = indexProject(r.root)
  const main = saveSnapshot(r.root, graph, "main"), only = saveSnapshot(r.root, graph, "only-a-snapshot")
  const cwd = tree({ "old.json": JSON.stringify(graph) })
  expect(resolveBaseArg(r.root, "old.json", cwd)).toBe(`file:${join(cwd, "old.json").replaceAll("\\", "/")}`)
  expect(resolveBaseArg(r.root, "main", cwd)).toBe(`git:${head}`)                 // the branch wins over the snapshot of the same name
  expect(resolveBaseArg(r.root, "snapshot:main", cwd)).toBe(`snapshot:${main.id}`)
  expect(resolveBaseArg(r.root, "only-a-snapshot", cwd)).toBe(`snapshot:${only.id}`)
  expect(() => resolveBaseArg(r.root, "no-such-thing", cwd)).toThrowError(expect.objectContaining({ code: "not-found", base: "no-such-thing" }))
  expect(() => resolveBaseArg(r.root, "missing.json", cwd)).toThrowError(expect.objectContaining({ code: "not-found" }))
})

test("warnings are sentences", () => {
  expect(warningTexts([{ kind: "settings-differ", files: [".gitignore", "tsconfig.json"] }, { kind: "outside-changes", files: ["../tsconfig.base.json"] }], m)).toEqual([
    "The settings differ between the two states (.gitignore, tsconfig.json): the set of files and the entry points may differ for that reason.",
    "Files outside the project folder differ between the two states and were read: ../tsconfig.base.json.",
  ])
})

test("a clean first commit has no default even with a saved snapshot and a session", () => {
  const r = repo({ "a.js": "export function a() {}" })
  saveSnapshot(r.root, indexProject(r.root), "first")
  const bases = listBases(r.root, { startedAt: "today" })
  expect(bases.default).toBeNull()
  expect(bases.options.map(o => o.info.kind)).toEqual(["git", "snapshot", "session"])
})

test("the branch point keeps its label when also among recent commits", () => {
  const r = repo({ "a.js": "1" })
  r.git("checkout", "-q", "-b", "work")
  r.write({ "a.js": "2" })
  r.commit("Feature")
  const { options, default: chosen } = listBases(r.root)
  expect(options).toHaveLength(2)
  expect(options[1]).toMatchObject({ id: chosen, info: { label: "branch point of main", why: "branch-point" } })
})

test("a comma inside an ignore mask is distinct from two masks", () => {
  const g = makeGraph({ nodes: [], edges: [] })
  const masks = (ignore: string[]) => ({ ...g, analysis: { ignore, detectors: [] } })
  expect(mismatch(masks(["one, two"]), masks(["one", "two"]))?.what).toBe("ignore")
})
