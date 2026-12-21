import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { expect, test, vi } from "vitest"
import type { BasesAnswer, ChangeReport } from "../../src/core/model.js"
import { listSnapshots, snapshotDir, type SnapshotInfo } from "../../src/core/snapshots/store.js"
import { APP, EDIT } from "../core/helpers/projects.js"
import { repo } from "../core/helpers/repo.js"
import { tree } from "../core/helpers/tree.js"
import { start } from "./helpers.js"

const statuses = (report: ChangeReport) => report.nodes.map((c) => `${c.status} ${c.id}`)

test("the bases of a repository, and the report against the default one", async () => {
  const r = repo(APP)
  r.write(EDIT)
  const s = await start(r.root)
  const bases = (await s.get("/api/bases")).body as BasesAnswer
  expect(bases).toMatchObject({ auto: true, default: `git:${r.git("rev-parse", "HEAD")}` })
  expect(bases.options[0]).toMatchObject({ id: bases.default, info: { kind: "git", label: "HEAD", why: "uncommitted" } })
  const report = (await s.get("/api/changes")).body as ChangeReport
  expect(report.base).toMatchObject({ kind: "git", label: "HEAD" })
  expect(statuses(report)).toEqual(["changed total.js#total", "added total.js#formatTotal", "removed total.js#legacy"])
  expect((await (await start(r.root, { autoChanges: false })).get("/api/bases")).body).toMatchObject({ auto: false })
})

test("a pinned base stays the same commit after the agent commits; without the pin the default moves on", async () => {
  const r = repo(APP)
  const first = r.git("rev-parse", "HEAD")
  r.write(EDIT)
  const s = await start(r.root)
  expect(((await s.get("/api/changes")).body as ChangeReport).base).toMatchObject({ commit: first })
  r.commit("Second")
  r.write({ "tax.js": "export function tax(n) { return n * 0.3 }\n" })
  r.commit("Third")
  await s.post("/api/reindex")
  const pinned = (await s.get(`/api/changes?base=git:${first}`)).body as ChangeReport
  expect(statuses(pinned)).toEqual(["changed tax.js#tax", "changed total.js#total", "added total.js#formatTotal", "removed total.js#legacy"])
  expect(pinned.base).toMatchObject({ commit: first, label: expect.stringMatching(/^[0-9a-f]{7} First$/) })
  const byDefault = (await s.get("/api/changes")).body as ChangeReport
  expect([byDefault.base, statuses(byDefault)]).toEqual([expect.objectContaining({ subject: "Second", why: "last-commit" }), ["changed tax.js#tax"]])
})

test("the earlier code of a function comes only from a commit", async () => {
  const r = repo(APP)
  const first = r.git("rev-parse", "HEAD")
  r.write(EDIT)
  const s = await start(r.root)
  const id = encodeURIComponent("total.js#legacy")
  expect((await s.get(`/api/source?id=${id}&base=git:${first}`)).body).toMatchObject({ code: "export function legacy() { return 0 }", startLine: 3, stale: false })
  expect((await s.get(`/api/source?id=${encodeURIComponent("total.js#total")}&base=git:${first}`)).body.code).toBe("export function total(n) { return n + tax(n) }")
  expect(await s.get(`/api/source?id=${encodeURIComponent("total.js#formatTotal")}&base=git:${first}`)).toMatchObject({ status: 404 })
  const snap = (await s.post("/api/snapshots", { name: "kept" })).body as SnapshotInfo
  await s.post("/api/reindex")
  const noCode = { status: 404, body: { error: "This earlier state keeps the graph, not the code: the code of an earlier state is shown only for a git commit." } }
  expect(await s.get(`/api/source?id=${id}&base=snapshot:${snap.id}`)).toEqual(noCode)
  expect(await s.get(`/api/source?id=${id}&base=session`)).toEqual(noCode)
})

test("a base is taken only in the forms the server gave out", async () => {
  const r = repo(APP)
  const s = await start(r.root)
  const status = async (base: string) => (await s.get(`/api/changes?base=${encodeURIComponent(base)}`)).status
  expect(await Promise.all(["HEAD", "git:HEAD", "file:/etc/passwd", "snapshot:../x", "--output=x"].map(status))).toEqual([400, 400, 400, 400, 400])
  expect(await status("git:" + "a".repeat(40))).toBe(404)
  expect(await status("snapshot:1766312345678-nope")).toBe(404)
  expect(await status("session")).toBe(404)                       // nothing was reindexed yet
})

test("without git: a snapshot from the screen, then the session, are what the report compares with", async () => {
  const data = tree({})
  vi.stubEnv("CODEGRAPH_HOME", data)
  const root = tree(APP)
  const s = await start(root)
  expect((await s.get("/api/bases")).body).toEqual({ options: [], default: null, auto: true })
  expect((await s.get("/api/changes")).body).toMatchObject({ base: null, nodes: [] })
  const files = () => readdirSync(root, { recursive: true }).map(String).sort()
  const before = files()
  const snap = await s.post("/api/snapshots", { name: "before" })
  expect(snap).toMatchObject({ status: 200, body: { name: "before", id: expect.stringMatching(/^\d{13}-before$/) } })
  expect(files()).toEqual(before)
  expect([(await s.post("/api/snapshots", { name: "before" })).status, (await s.post("/api/snapshots", { name: "a b" })).status]).toEqual([409, 400])
  writeFileSync(join(root, "total.js"), EDIT["total.js"])
  await s.post("/api/reindex")
  const report = (await s.get("/api/changes")).body as ChangeReport
  expect(report.base).toMatchObject({ kind: "snapshot", name: "before" })
  expect(statuses(report)).toEqual(["changed total.js#total", "added total.js#formatTotal", "removed total.js#legacy"])
  expect(((await s.get("/api/bases")).body as BasesAnswer).options.map((o) => o.info.kind)).toEqual(["snapshot", "session"])
  expect(statuses((await s.get("/api/changes?base=session")).body as ChangeReport)).toEqual(statuses(report))
})

test("a mistake in the layer rules is an answer, not a crash; without the git program the report has no base", async () => {
  const root = tree({ ...APP, "codegraph.config.json": '{ "layers": [{ "name": "ui" }] }' })
  const s = await start(root)
  expect(await s.get("/api/changes")).toEqual({ status: 400, body: { error: 'codegraph.config.json: layer "ui" has neither "files" nor "packages".' } })
  const r = repo(APP)
  r.write(EDIT)
  vi.stubEnv("PATH", tree({}))
  expect((await (await start(r.root)).get("/api/changes")).body).toMatchObject({ base: null })
})

test("after a refresh a kept earlier state still gives the earlier code, and the settings warning is that of this moment", async () => {
  const r = repo(APP)
  const base = `git:${r.git("rev-parse", "HEAD")}`
  r.write(EDIT)
  const s = await start(r.root)
  expect(((await s.get(`/api/changes?base=${base}`)).body as ChangeReport).warnings).toEqual([])
  r.write({ "tax.js": "export function tax(n) { return n * 0.3 }\n", "package.json": '{ "type": "module", "private": true }' })   // edited after the earlier state was built
  await s.post("/api/reindex")
  const report = (await s.get(`/api/changes?base=${base}`)).body as ChangeReport
  expect(statuses(report)).toContain("changed tax.js#tax")
  expect(report.warnings).toEqual(["The settings differ between the two states (package.json): the set of files and the entry points may differ for that reason."])
  expect((await s.get(`/api/source?id=${encodeURIComponent("tax.js#tax")}&base=${base}`)).body).toMatchObject({ code: "export function tax(n) { return n * 0.2 }", stale: false })
})

test("reverting an edit with CRLF clears the cached file change and the earlier source stays current", async () => {
  const a = "export function a() { return 1 }\n"
  const r = repo({ "a.js": a, "b.js": "export function b() { return 1 }\n" })
  r.git("config", "core.autocrlf", "true")
  const base = `git:${r.git("rev-parse", "HEAD")}`
  r.write({ "a.js": "export function a() { return 2 }\r\n" })
  const s = await start(r.root)
  const report = async () => (await s.get(`/api/changes?base=${base}`)).body as ChangeReport
  expect(statuses(await report())).toEqual(["changed a.js#a"])
  r.write({ "a.js": a.replace("\n", "\r\n") })
  await s.post("/api/reindex")
  expect(await report()).toMatchObject({ files: [], nodes: [] })
  expect((await s.get(`/api/source?base=${base}&id=a.js%23a`)).body).toMatchObject({ stale: false, code: a.trim() })
  r.write({ "b.js": "export function b() { return 3 }\r\n" })
  await s.post("/api/reindex")
  expect((await report()).files).toEqual([{ status: "changed", path: "b.js" }])
})

test("a cached commit reports a newly changed parent config and stops warning after a revert", async () => {
  const r = repo({
    "base.json": "{}", "unrelated.json": "{}",
    "app/tsconfig.json": '{ "extends": "../base.json" }', "app/a.ts": "export const a = 1\n",
  })
  const base = `git:${r.git("rev-parse", "HEAD")}`
  const s = await start(join(r.root, "app"))
  const warnings = async () => ((await s.get(`/api/changes?base=${base}`)).body as ChangeReport).warnings
  expect(await warnings()).toEqual([])
  r.write({ "base.json": '{ "compilerOptions": { "strict": true } }', "unrelated.json": '{ "x": 1 }' })
  await s.post("/api/reindex")
  expect(await warnings()).toEqual(["Files outside the project folder differ between the two states and were read: ../base.json."])
  r.write({ "base.json": "{}" })
  await s.post("/api/reindex")
  expect(await warnings()).toEqual([])
})

test("a repository before its first commit explains why there is no comparison", async () => {
  const s = await start(repo(APP, { commit: false }).root)
  expect((await s.get("/api/changes")).body).toMatchObject({
    base: null, warnings: ["No commit is available in this git repository."],
  })
})

test("a default snapshot of another version is left out with a warning; named, it is refused", async () => {
  const root = tree(APP)
  const s = await start(root)
  const snap = (await s.post("/api/snapshots", { name: "old" })).body as SnapshotInfo
  const path = join(snapshotDir(root), snap.id + ".json.gz")
  const saved = JSON.parse(gunzipSync(readFileSync(path)).toString())
  saved.graph.tool.version = "0.0.1"
  writeFileSync(path, gzipSync(JSON.stringify(saved)))
  const byDefault = await s.get("/api/changes")
  expect(byDefault.status).toBe(200)
  expect(byDefault.body).toMatchObject({ base: null, warnings: [expect.stringMatching(/^The newest snapshot was not used: That graph was made by codegraph 0\.0\.1/)] })
  expect(await s.get(`/api/changes?base=snapshot:${snap.id}`)).toMatchObject({ status: 409, body: { error: expect.stringContaining("That graph was made by codegraph 0.0.1") } })
})

test("the new routes answer only to the local host", async () => {
  const s = await start(tree(APP))
  const code = (path: string, method = "GET") => new Promise<number>((resolve) =>
    http.request({ host: "127.0.0.1", port: s.port, path, method, headers: { Host: "evil.example" } }, (res) => { res.resume(); resolve(res.statusCode!) }).end())
  expect(await Promise.all([code("/api/bases"), code("/api/changes"), code("/api/snapshots", "POST")])).toEqual([403, 403, 403])
})

test("snapshot bodies are a JSON object with only an optional name, at most 1024 bytes", async () => {
  const root = tree(APP)
  const s = await start(root)
  for (const body of [null, [], { name: 4 }, { extra: true }, { name: "" }]) {
    expect((await s.post("/api/snapshots", body)).status).toBe(400)
  }
  const send = async (body: string) => (await fetch(s.url + "/api/snapshots", { method: "POST", body })).status
  expect(await send("{")).toBe(400)
  expect(await send("{}".padEnd(1025))).toBe(400)
  expect(listSnapshots(root)).toEqual([])
  expect(await send("{}".padEnd(1024))).toBe(200)
  expect(listSnapshots(root)).toHaveLength(1)
})

test("the session base appears only after a successful reindex", async () => {
  const root = tree(APP)
  const s = await start(root, { reindex: () => { throw new Error("boom") } })
  expect((await s.post("/api/reindex")).status).toBe(500)
  expect((await s.get("/api/bases")).body.options).toEqual([])
  expect((await s.get("/api/changes?base=session")).status).toBe(404)
})

test("a clean working tree can differ from the last indexed graph and must not poison the commit cache", async () => {
  const r = repo(APP)
  const base = `git:${r.git("rev-parse", "HEAD")}`
  r.write(EDIT)
  const s = await start(r.root)
  r.write(APP)
  const first = await s.get(`/api/changes?base=${base}`)
  expect(statuses(first.body)).toContain("removed total.js#legacy")
  await s.post("/api/reindex")
  expect(statuses((await s.get(`/api/changes?base=${base}`)).body)).toEqual([])
  const id = encodeURIComponent("total.js#legacy")
  expect((await s.get(`/api/source?id=${id}&base=${base}`)).body.code).toBe("export function legacy() { return 0 }")
})
