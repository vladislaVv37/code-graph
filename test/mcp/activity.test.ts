import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { runCli } from "../../src/cli/main.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { activityEntry, activityFile, appendActivity, footprint, readActivity } from "../../src/mcp/activity.js"
import { projectFingerprint } from "../../src/mcp/fingerprint.js"
import { ProjectTools } from "../../src/mcp/tools.js"
import { makeGraph } from "../core/helpers/graph.js"
import { tree } from "../core/helpers/tree.js"
import { start } from "../server/helpers.js"

const files = { "a.ts": "export function start(){\n  return cost() // private implementation\n}\nfunction cost(){return 1}" }
const demo = () => activityEntry("find", { query: "q" }, [], undefined, { v: "demo" }, 30, 10)

test("the activity file holds structured references and measurements, never answers, source or invalid fields", () => {
  const root = tree(files)
  const tools = new ProjectTools({ root, activity: true })
  const id = "a.ts#start"
  const result = tools.prepare("function", { id, code: true })
  expect(result.text).toContain("private implementation")
  expect(existsSync(activityFile(root))).toBe(false)
  result.delivered()
  const invalid = tools.prepare("find", { query: "q", unexpected: "do not store me" })
  invalid.delivered()
  tools.prepare("find", { query: "λ".repeat(300) }).delivered()
  const logged = readFileSync(activityFile(root), "utf8")
  expect(logged).not.toMatch(/private implementation|do not store me|unexpected|signature|return /)
  const { entries } = readActivity(root)
  expect(entries).toHaveLength(3)
  expect(entries[0]).toMatchObject({ tool: "function", args: { id, code: true }, targets: [id], files: 1,
    ids: [id, "a.ts#cost"], idsTotal: 2, bytes: Buffer.byteLength(result.text), sourceBytes: Buffer.byteLength(files["a.ts"]) })
  expect(entries[1]).toMatchObject({ error: true, args: {} })
  expect(entries[2].args.query).toHaveLength(200)
  expect(readdirSync(root)).toEqual(["a.ts"])
})

test("activity counts all distinct references but keeps only 300 ids, even when code contains a valid id", () => {
  const ids = Array.from({ length: 350 }, (_, i) => `${i}.ts#run`)
  const index = buildIndex(makeGraph({ nodes: [...ids, "code.ts#unrelated"], edges: [] }))
  const answer = { code: "code.ts#unrelated", doc: "code.ts#unrelated", targets: ids, callers: [{ id: ids[0] }] }
  expect(footprint(index, answer)).toEqual({ ids: ids.slice(0, 300), idsTotal: 350, sourceBytes: 35_000, files: 350 })
})

test("the feed records previous and removed ids without inventing source bytes for missing files", () => {
  const index = buildIndex(makeGraph({ nodes: ["a.ts#current", "b.ts#other"], edges: [] }))
  const response = {
    reused: "b.ts#other", movedFrom: "old.ts#current",
    nodes: [{ status: "moved", id: "a.ts#current", before: "old.ts#current" }, { status: "removed", id: "gone.ts#old" }],
    removedLinks: [{ from: "gone.ts#caller", fromGone: true, to: "gone.ts#old", toGone: true }],
    files: [{ status: "moved", path: "a.ts", before: "old.ts" }], entryPoints: [{ id: "route:GET /items" }],
  }
  const logged = footprint(index, response)
  expect(logged.ids.sort()).toEqual(["a.ts#current", "b.ts#other", "gone.ts#caller", "gone.ts#old", "old.ts#current"])
  expect(logged).toMatchObject({ idsTotal: 5, files: 2, sourceBytes: 200 })
})

test("an interrupted last line does not swallow the next complete call", () => {
  const root = tree(files), first = demo(), last = demo()
  appendActivity(root, first)
  appendFileSync(activityFile(root), '{"id":"interrupted')
  appendActivity(root, last)
  expect(readActivity(root).entries).toEqual([first, last])
})

test("the API only returns later complete records, recognizes old versions, and clears outside the source tree", async () => {
  const root = tree(files), before = projectFingerprint(root)()
  const api = await start(root, { before })
  const all = async (after = "") => (await api.get("/api/activity?after=" + after)).body
  expect(await all()).toMatchObject({ entries: [], reset: true, v: before })
  expect((await api.post("/api/activity")).status).toBe(405)
  expect(existsSync(activityFile(root))).toBe(false)
  const tools = new ProjectTools({ root, activity: true })
  tools.prepare("blast_radius", { target: "start" }).delivered()
  const first = (await all()).entries[0]
  expect(first.v).toBe(before)
  appendFileSync(activityFile(root), "oops\n{}\nnull\n")
  writeFileSync(join(root, "a.ts"), "function other() {}")
  tools.prepare("trail", { from: "other" }).delivered()
  const next = await all(first.id)
  expect(next.entries).toHaveLength(1)
  expect(next.reset).toBe(false)
  expect(next.entries[0].v).not.toBe(next.v)
  const { body } = await api.post("/api/reindex")
  expect(await all(next.entries[0].id)).toEqual({ entries: [], reset: false, firstId: first.id, generatedAt: body.generatedAt, v: next.entries[0].v })
  expect((await all("rotated")).entries).toHaveLength(2)
  vi.stubEnv("CLAUDE_PROJECT_DIR", root)
  const io = { cwd: tree({}), stdout: vi.fn(), stderr: vi.fn() }
  writeFileSync(join(root, "codegraph.config.json"), "{")
  expect(await runCli(["mcp", "--clear-activity"], io)).toBe(0)
  expect(io.stdout).not.toHaveBeenCalled()
  expect(existsSync(activityFile(root))).toBe(false)
  expect(await all(first.id)).toMatchObject({ entries: [], reset: true })
})

test("logs exceeding one MiB keep the most recent 300 valid records and reset a removed cursor", () => {
  const root = tree(files), first = demo()
  appendActivity(root, first)
  const rows = Array.from({ length: 360 }, () => ({ ...demo(), args: { target: Array(20).fill("q".repeat(180)) } }))
  appendFileSync(activityFile(root), rows.map(e => JSON.stringify(e)).join("\n") + "\n")
  const last = demo()
  appendActivity(root, last)
  const page = readActivity(root, first.id)
  expect(page.reset).toBe(true)
  expect(page.entries).toHaveLength(300)
  expect(page.entries[0].id).toBe(rows.at(-299)!.id)
  expect(page.entries.at(-1)).toEqual(last)
  expect(readActivity(root, rows.at(-1)!.id)).toEqual({ entries: [last], firstId: rows.at(-299)!.id, reset: false })
})

test("a data directory inside the project cannot make MCP write into that project", () => {
  const root = tree(files)
  vi.stubEnv("CODEGRAPH_HOME", join(root, "data"))
  const log = vi.fn()
  const tools = new ProjectTools({ root, activity: true, log })
  const result = tools.prepare("overview", {})
  result.delivered()
  expect(result.isError).toBe(false)
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/outside the project/))
  expect(readdirSync(root)).toEqual(["a.ts"])
})
