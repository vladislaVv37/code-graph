import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, sep } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import {
  dataDir, deleteAllSnapshots, deleteSnapshot, isSnapshotName, listSnapshots, readSnapshot, saveSnapshot, snapshotDir,
} from "../../src/core/snapshots/store.js"
import { tree } from "./helpers/tree.js"

beforeEach(() => { vi.stubEnv("CODEGRAPH_HOME", tree({})) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const BODY = "MARKER_7f3a"
const project = () => tree({ "a.js": `function alpha() { return "${BODY}" }\nalpha()\n` })
const home = () => { const dir = tree({}); vi.stubEnv("CODEGRAPH_HOME", dir); return dir }
const listing = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort()

test("the data folder follows the platform", () => {
  expect(dataDir({ CODEGRAPH_HOME: "/x/home" }, "linux", "/h")).toBe("/x/home")
  expect(dataDir({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32", "C:\\Users\\u")).toBe(join("C:\\Users\\u\\AppData\\Local", "codegraph"))
  expect(dataDir({}, "darwin", "/Users/u")).toBe(join("/Users/u", "Library", "Application Support", "codegraph"))
  expect(dataDir({ XDG_DATA_HOME: "/x/data" }, "linux", "/h")).toBe(join("/x/data", "codegraph"))
  expect(dataDir({}, "linux", "/h")).toBe(join("/h", ".local", "share", "codegraph"))
})

test("a snapshot is saved outside the project and read back as the same graph", () => {
  const data = home(), root = project(), graph = indexProject(root)
  const before = listing(root)
  const info = saveSnapshot(root, graph, "before")
  expect(info).toMatchObject({ name: "before", id: expect.stringMatching(/^\d{13}-before$/) })
  expect(listing(root)).toEqual(before)
  expect(snapshotDir(root).startsWith(join(data, "snapshots"))).toBe(true)
  expect(readSnapshot(root, "before")?.graph).toEqual(graph)
  expect(readSnapshot(root, info.id)?.info).toEqual(info)
  expect(readSnapshot(root, "nope")).toBeNull()
})

test("a snapshot holds the graph and no function body", () => {
  home()
  const root = project()
  const info = saveSnapshot(root, indexProject(root))
  const text = gunzipSync(readFileSync(join(snapshotDir(root), info.id + ".json.gz"))).toString()
  expect(text).toContain("alpha")
  expect(text).not.toContain(BODY)
  expect(info.name).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/)
})

test("the list is newest first and keeps twenty", () => {
  home()
  const root = project(), graph = indexProject(root)
  vi.useFakeTimers()
  for (let i = 1; i <= 22; i++) { vi.setSystemTime(new Date(2026, 0, 1, 12, 0, i)); saveSnapshot(root, graph, `s${i}`) }
  vi.useRealTimers()
  const names = listSnapshots(root).map((s) => s.name)
  expect([names.length, names[0], names[19]]).toEqual([20, "s22", "s3"])
})

test("names: what is allowed, a taken name is refused, two default names in one second differ", () => {
  home()
  const root = project(), graph = indexProject(root)
  expect(["v1.2_x-3", "a b", "", "x".repeat(41), "a/b", "ок"].map(isSnapshotName)).toEqual([true, false, false, false, false, false])
  expect(() => saveSnapshot(root, graph, "a b")).toThrowError(expect.objectContaining({ code: "bad-name" }))
  saveSnapshot(root, graph, "one")
  expect(() => saveSnapshot(root, graph, "one")).toThrowError(expect.objectContaining({ code: "name-taken" }))
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 0))
  const [a, b] = [saveSnapshot(root, graph), saveSnapshot(root, graph)]
  vi.useRealTimers()
  expect(b.name).toBe(a.name + "-2")
})

test("one snapshot and all snapshots can be deleted; another project is not touched", () => {
  home()
  const root = project(), other = project(), graph = indexProject(root)
  saveSnapshot(root, graph, "one"); saveSnapshot(root, graph, "two"); saveSnapshot(other, indexProject(other), "theirs")
  expect([deleteSnapshot(root, "one"), deleteSnapshot(root, "one")]).toEqual([true, false])
  expect(deleteAllSnapshots(root)).toBe(1)
  expect(listSnapshots(root)).toEqual([])
  expect(listSnapshots(other).map((s) => s.name)).toEqual(["theirs"])
})

test("two spellings of one folder share their snapshots; a broken file says so", () => {
  home()
  const root = project()
  const info = saveSnapshot(root, indexProject(root), "one")
  expect(listSnapshots(root + sep).map((s) => s.name)).toEqual(["one"])
  writeFileSync(join(snapshotDir(root), info.id + ".json.gz"), "not gzip")
  expect(() => readSnapshot(root, "one")).toThrowError(expect.objectContaining({ code: "unreadable" }))
})

test("invalid snapshot contents and unrelated files are handled separately", () => {
  const root = project(), graph = indexProject(root)
  const info = saveSnapshot(root, graph, "local")
  const dir = snapshotDir(root)
  const path = join(dir, info.id + ".json.gz")
  writeFileSync(join(dir, "unrelated.json.gz"), "keep")
  for (const text of ["{", "{}", JSON.stringify({ ...info, snapshot: 1, graph: {} })]) {
    writeFileSync(path, gzipSync(text))
    expect(() => readSnapshot(root, info.id)).toThrowError(expect.objectContaining({ code: "unreadable" }))
  }
  expect(listSnapshots(root)).toEqual([info])
  expect(deleteAllSnapshots(root)).toBe(1)
  expect(listing(dir)).toEqual(["unrelated.json.gz"])
})
