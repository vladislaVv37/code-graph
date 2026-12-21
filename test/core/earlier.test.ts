import { readdirSync, readFileSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { pairNodes, type NodePairing } from "../../src/core/changes/pair.js"
import { earlierFromGit, earlierSource, settingsWarning } from "../../src/core/git/earlier.js"
import { findRepo, headCommit } from "../../src/core/git/git.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { Graph } from "../../src/core/model.js"
import { readNodeSource } from "../../src/core/source.js"
import { viewKey } from "../../src/core/view/disk.js"
import { isolateGit, repo, type Repo } from "./helpers/repo.js"

isolateGit()
const compare = (r: Repo, dir = "", commit?: string) => {
  const root = join(r.root, dir), at = findRepo(root)!
  const current = indexProject(root)
  const earlier = earlierFromGit(root, at, commit ?? headCommit(at)!.hash, { current })
  return { root, current, earlier, pairing: pairNodes(earlier.graph, current) }
}
const changed = (p: NodePairing) => p.pairs.filter((x) => x.changed).map((x) => x.after)

test("nothing changed: the earlier state is the current graph and nothing is indexed twice", () => {
  const { current, earlier } = compare(repo({ "a.js": "function a() {}\n" }))
  expect(earlier.graph).toBe(current)
  expect(earlier.warnings).toEqual([])
})

test("an edited function is the one changed node; a file git does not know is added", () => {
  const r = repo({ "a.js": "function a() { return 1 }\nfunction b() { return 1 }\na(); b()\n" })
  r.write({ "a.js": "function a() { return 2 }\nfunction b() { return 1 }\na(); b()\n", "new.js": "function n() {}\n" })
  const { pairing } = compare(r)
  expect(changed(pairing)).toEqual(["a.js#a"])
  expect([...pairing.added].sort()).toEqual(["new.js#<module>", "new.js#n"])
  expect(pairing.removed).toEqual([])
})

test("a deleted file in a deleted folder: its functions are removed and their earlier text can be read", () => {
  const r = repo({ "a.js": "function a() {}\n", "old/gone.js": "function gone() {\n  return 1\n}\n" })
  r.write({ "old/gone.js": null })
  const { root, earlier, pairing } = compare(r)
  expect(pairing.removed).toContain("old/gone.js#gone")
  expect(readNodeSource(earlier.graph, root, "old/gone.js#gone", earlier.view)).toMatchObject({ code: "function gone() {\n  return 1\n}", stale: false })
})

test("a working copy with CRLF over LF and one function really edited: only that function is changed", () => {
  const r = repo({ "a.js": "function a() {\n  return 1\n}\nfunction b() {\n  return 1\n}\n" })
  r.write({ "a.js": "function a() {\r\n  return 1\r\n}\r\nfunction b() {\r\n  return 2\r\n}\r\n" })
  expect(changed(compare(r).pairing)).toEqual(["a.js#b"])
})

test("a file renamed without an edit is a file moved whole", () => {
  const r = repo({ "old.js": "function f() { return 1 }\nfunction g() { return 1 }\n", "keep.js": "function k() {}\n" })
  r.git("mv", "old.js", "new.js")
  const { pairing } = compare(r)
  expect(pairing.files.get("old.js")).toBe("new.js")
  expect([pairing.added, pairing.removed, changed(pairing)]).toEqual([[], [], []])
})

test("a rename over LF in git and CRLF on disk still pairs the file as a whole", () => {
  const r = repo({ "old.js": "export function f() { return 1 }\n" })
  r.git("config", "core.autocrlf", "true")
  r.git("mv", "old.js", "new.js")
  r.write({ "new.js": "export function f() { return 1 }\r\n" })
  expect(compare(r).pairing.files.get("old.js")).toBe("new.js")
})

test("a project in a subfolder of the repository, with spaces and non-ASCII letters in the paths", () => {
  const r = repo({ "apps/мой проект/src/модуль.ts": "export function привет() { return 1 }\n", "other/b.js": "function b() {}\n" })
  r.write({ "apps/мой проект/src/модуль.ts": "export function привет() { return 2 }\n", "other/b.js": "function b() { return 1 }\n" })
  const { pairing, earlier } = compare(r, "apps/мой проект")
  expect(changed(pairing)).toEqual(["src/модуль.ts#привет"])
  expect(earlier.graph.files.map((f) => f.path)).toEqual(["src/модуль.ts"])
  expect(earlier.warnings).toEqual([])
})

test("a new config one level above the project is absent in the earlier state, and the report is warned", () => {
  const r = repo({
    "app/tsconfig.json": '{ "extends": "../tsconfig.base.json", "compilerOptions": { "module": "esnext", "moduleResolution": "bundler" } }',
    "app/src/main.ts": 'import { helper } from "@lib/helper"\nexport function main() { return helper() }\n',
    "app/src/lib/helper.ts": "export function helper() { return 1 }\n",
  })
  r.write({ "tsconfig.base.json": '{ "compilerOptions": { "baseUrl": "./app", "paths": { "@lib/*": ["src/lib/*"] } } }' })
  const { current, earlier } = compare(r, "app")
  const calls = (g: Graph) => g.edges.filter((e) => e.kind === "call").map((e) => `${e.from} -> ${e.to}`)
  expect(calls(current)).toEqual(["src/main.ts#main -> src/lib/helper.ts#helper"])
  expect(calls(earlier.graph)).toEqual([])
  expect(earlier.warnings).toEqual([{ kind: "outside-changes", files: ["../tsconfig.base.json"] }])
})

test("a file with a syntax error, now or earlier, does not stop the comparison", () => {
  const r = repo({ "a.js": "function a() { return 1 }\n", "broken.js": "function half( {\n" })
  r.write({ "a.js": "function a() { return 2 }\nfunction (\n" })
  const { pairing } = compare(r)
  expect(pairing.pairs.some((x) => x.after === "a.js#a" && x.changed)).toBe(true)
})

test("the earlier state is read with its own settings, also when they were broken, and the report is warned", () => {
  const r = repo({
    ".gitignore": "gen/\n", "codegraph.config.json": '{ "layers": "nonsense", "ignore": ["skip/**"] }',
    "a.js": "function a() {}\n", "gen/out.js": "function generated() {}\n", "skip/s.js": "function skipped() {}\n",
  })
  r.write({ ".gitignore": "", "codegraph.config.json": "{}" })
  const { current, earlier } = compare(r)
  const names = (g: Graph) => g.nodes.filter((n) => n.kind === "function").map((n) => n.name).sort()
  expect(names(current)).toEqual(["a", "generated", "skipped"])
  expect(names(earlier.graph)).toEqual(["a"])
  expect(earlier.warnings).toEqual([{ kind: "settings-differ", files: [".gitignore", "codegraph.config.json"] }])
})

test("an earlier content that is not in the repository makes the file absent and warns", () => {
  const r = repo({ "a.js": "function a() { return 1 }\n", "b.js": "function b() {}\n" })
  const blob = r.git("rev-parse", "HEAD:a.js")
  r.write({ "a.js": "function a() { return 2 }\n" })
  rmSync(join(r.root, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true })      // the test's own repository
  const { earlier } = compare(r)
  expect(earlier.graph.files.map((f) => f.path)).toEqual(["b.js"])
  expect(earlier.warnings).toEqual([{ kind: "missing-objects", files: ["a.js"] }])
})

test("the comparison leaves the index and the project files as they were", () => {
  const r = repo({ "a.js": "function a() { return 1 }\n", "b.js": "function b() {}\n" })
  r.write({ "a.js": "function a() { return 2 }\n" })
  r.touch("b.js")
  const state = () => [readFileSync(join(r.root, ".git/index")).toString("hex"), readdirSync(r.root).sort().join()]
  const before = state()
  compare(r)
  expect(state()).toEqual(before)
})

test("the earlier code of a node is read from git when it is asked for, also for a file edited after the graph was built", () => {
  const r = repo({ "a.js": "function a() { return 1 }\n", "b.js": "function b() {\n  return 1\n}\n", "c.js": "function c() {}\n" })
  const head = r.git("rev-parse", "HEAD")
  r.write({ "a.js": "function a() { return 2 }\n" })
  const { root, earlier } = compare(r)                       // b.js is as committed: the graph was built from the file on disk
  const source = (id: string) => earlierSource(root, findRepo(root)!, head, earlier.graph, id)
  r.write({ "b.js": "// a new first line\nfunction b() {\n  return 2\n}\n" })
  expect(source("b.js#b")).toMatchObject({ code: "function b() {\n  return 1\n}", startLine: 1, endLine: 3, stale: false })
  r.write({ "b.js": null })
  expect(source("b.js#b")).toMatchObject({ code: "function b() {\n  return 1\n}", stale: false })
  expect(source("a.js#a")).toMatchObject({ code: "function a() { return 1 }", stale: false })
  expect(source("c.js#c")).toMatchObject({ code: "function c() {}", stale: false })          // not changed: read from disk
})

test("the earlier code is not stale because git and the disk end their lines differently", () => {
  const r = repo({ "b.js": "function b() {\n  return 1\n}\n" })
  const head = r.git("rev-parse", "HEAD")
  r.git("config", "core.autocrlf", "true")
  r.write({ "b.js": "function b() {\r\n  return 1\r\n}\r\n", "new.js": "function n() {}\n" })   // b.js: the same text with CRLF, no change for git
  const { root, earlier } = compare(r)                       // indexed because of new.js; b.js was read from disk, with CRLF
  r.write({ "b.js": "function b() {\r\n  return 2\r\n}\r\n" })
  expect(earlierSource(root, findRepo(root)!, head, earlier.graph, "b.js#b")).toMatchObject({ code: "function b() {\n  return 1\n}", stale: false })
})

test("the settings warning is that of the moment it is asked for", () => {
  const r = repo({ "package.json": '{ "type": "module" }', "a.js": "export function a() {}\n" })
  const at = findRepo(r.root)!, head = r.git("rev-parse", "HEAD")
  expect(settingsWarning(r.root, at, head)).toBeNull()
  r.write({ "package.json": '{ "type": "module", "private": true }', "tsconfig.json": "{}" })
  expect(settingsWarning(r.root, at, head)).toEqual({ kind: "settings-differ", files: ["package.json", "tsconfig.json"] })
})

test("each side reads its own pnpm workspaces and reports a settings change", () => {
  const r = repo({
    "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n",
    "apps/cart/package.json": '{"name":"cart"}',
    "apps/cart/index.js": "export function total() { return 3 }\n",
  })
  r.write({ "pnpm-workspace.yaml": "packages: ['other/*']\n" })
  const { current, earlier } = compare(r)
  expect(earlier.graph.entryPoints.map(e => e.id)).toEqual(["export:apps/cart/index.js#total"])
  expect(current.entryPoints).toEqual([])
  expect(earlier.warnings).toEqual([{ kind: "settings-differ", files: ["pnpm-workspace.yaml"] }])
})

test("an earlier state that cannot be indexed says that it is the earlier one", () => {
  const r = repo({ "codegraph.config.json": "{ broken", "a.js": "function a() {}\n" })
  r.write({ "codegraph.config.json": "{}" })
  const at = findRepo(r.root)!, head = headCommit(at)!.hash
  expect(() => earlierFromGit(r.root, at, head, { current: indexProject(r.root) }))
    .toThrowError(new RegExp(`^The state of ${head.slice(0, 7)} cannot be read: codegraph\\.config\\.json`))
})

test.runIf(viewKey("A") === viewKey("a"))("a disk-only case rename still maps the graph path back to git", () => {
  const r = repo({ "file.js": "function f() { return 1 }\n", "Package.json": "{}" })
  const head = r.git("rev-parse", "HEAD")
  renameSync(join(r.root, "file.js"), join(r.root, "File.js"))
  r.write({ "File.js": "function f() { return 2 }\n", "Package.json": '{ "private": true }' })
  const { root, earlier, pairing } = compare(r)
  expect(changed(pairing)).toEqual(["File.js#f"])
  expect(earlier.warnings).toEqual([{ kind: "settings-differ", files: ["package.json"] }])
  expect(earlierSource(root, findRepo(root)!, head, earlier.graph, "File.js#f"))
    .toMatchObject({ stale: false, code: "function f() { return 1 }" })
})
