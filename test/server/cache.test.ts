import { beforeEach, expect, test, vi } from "vitest"
import { changesSince, findRepo, untrackedFiles } from "../../src/core/git/git.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { APP, EDIT } from "../core/helpers/projects.js"
import { repo } from "../core/helpers/repo.js"
import { start } from "./helpers.js"

beforeEach(() => { vi.clearAllMocks() })
vi.mock("../../src/core/git/git.js", async (original) => {
  const real = await original<typeof import("../../src/core/git/git.js")>()
  return { ...real, changesSince: vi.fn(real.changesSince), findRepo: vi.fn(real.findRepo), untrackedFiles: vi.fn(real.untrackedFiles) }
})
vi.mock("../../src/core/indexer/indexProject.js", async (original) => {
  const real = await original<typeof import("../../src/core/indexer/indexProject.js")>()
  return { ...real, indexProject: vi.fn(real.indexProject) }
})
const earlierRuns = () => vi.mocked(indexProject).mock.calls.filter(([, options]) => options?.view !== undefined).length

test("the earlier state of a commit is indexed once and then kept; other dependencies build it anew", async () => {
  const r = repo({ ...APP, "package-lock.json": "{}" })
  const first = r.git("rev-parse", "HEAD")
  r.write(EDIT)
  const s = await start(r.root)                      // the helper of changes.test.ts, moved to test/server/helpers.ts
  await s.get(`/api/changes?base=git:${first}`)
  r.write({ "tax.js": "export function tax(n) { return n * 0.3 }\n" })   // the working tree goes on changing: the graph of the commit is still right
  await s.post("/api/reindex")
  await s.get(`/api/changes?base=git:${first}`)
  await s.get(`/api/source?id=${encodeURIComponent("total.js#legacy")}&base=git:${first}`)
  await s.get(`/api/source?id=${encodeURIComponent("tax.js#tax")}&base=git:${first}`)
  expect(earlierRuns()).toBe(1)
  r.write({ "package-lock.json": '{ "lockfileVersion": 3 }' })
  await s.get(`/api/changes?base=git:${first}`)
  expect(earlierRuns()).toBe(2)
})

test("a comparison reads the diff once per commit and request, including when HEAD is the default", async () => {
  const r = repo(APP)
  const first = r.git("rev-parse", "HEAD")
  r.write(EDIT)
  const s = await start(r.root)
  const reads = () => vi.mocked(changesSince).mock.calls.map(([, hash]) => hash)
  expect((await s.get("/api/changes")).body).toMatchObject({ base: { commit: first, why: "uncommitted" } })
  expect(reads()).toEqual([first])
  expect(findRepo).toHaveBeenCalledTimes(1)
  r.write({ ...APP, "new.js": "export function added() {}\n" })
  await s.post("/api/reindex")
  expect((await s.get(`/api/changes?base=git:${first}`)).body).toMatchObject({ nodes: [{ id: "new.js#added", status: "added" }] })
  expect(reads()).toEqual([first, first])
  expect(untrackedFiles).toHaveBeenCalledTimes(2)
  const second = r.commit("Second")
  expect((await s.get(`/api/changes?base=git:${first}`)).body).toMatchObject({ base: { commit: first, why: "last-commit" } })
  expect(reads()).toEqual([first, first, second, first])
  expect(untrackedFiles).toHaveBeenCalledTimes(3)
})

test("a request for earlier source reads the working tree diff only once", async () => {
  const r = repo(APP)
  const first = r.git("rev-parse", "HEAD")
  r.write(EDIT)
  const s = await start(r.root)
  const url = `/api/source?id=total.js%23legacy&base=git:${first}`
  expect((await s.get(url)).body).toMatchObject({ code: "export function legacy() { return 0 }" })
  expect(changesSince).toHaveBeenCalledTimes(1)
  r.write(APP)
  expect((await s.get(url)).body).toMatchObject({ code: "export function legacy() { return 0 }" })
  expect(changesSince).toHaveBeenCalledTimes(2)
  expect(earlierRuns()).toBe(1)
})

test("at most two earlier states are kept", async () => {
  const r = repo(APP)
  const commits = [r.git("rev-parse", "HEAD")]
  for (const rate of ["0.3", "0.4"]) { r.write({ "tax.js": `export function tax(n) { return n * ${rate} }\n` }); commits.push(r.commit(`Rate ${rate}`)) }
  r.write(EDIT)
  const s = await start(r.root)
  for (const c of [...commits, commits[0]]) await s.get(`/api/changes?base=git:${c}`)
  expect(earlierRuns()).toBe(4)                      // the first commit was dropped when the third came, and is built again
  await s.get(`/api/changes?base=git:${commits[0]}`)
  await s.get(`/api/changes?base=git:${commits[2]}`)
  expect(earlierRuns()).toBe(4)
})

test("a cache hit makes that base the most recently used one", async () => {
  const r = repo(APP)
  const a = r.git("rev-parse", "HEAD")
  r.write(EDIT)
  const b = r.commit("Second")
  r.write({ "tax.js": "export function tax() { return 1 }\n" })
  const c = r.commit("Third")
  r.write({ "tax.js": "export function tax() { return 2 }\n" })
  const s = await start(r.root)
  for (const hash of [a, b, a, c, a]) expect((await s.get(`/api/changes?base=git:${hash}`)).status).toBe(200)
  expect(earlierRuns()).toBe(3)
  expect((await s.get(`/api/changes?base=git:${b}`)).status).toBe(200)
  expect(earlierRuns()).toBe(4)
})
