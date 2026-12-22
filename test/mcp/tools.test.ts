import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, expect, test, vi } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { saveSnapshot } from "../../src/core/snapshots/store.js"
import { LiveIndex } from "../../src/mcp/live.js"
import type { ToolName } from "../../src/mcp/schema.js"
import { ProjectTools } from "../../src/mcp/tools.js"
import { isolateGit, repo } from "../core/helpers/repo.js"
import { tree } from "../core/helpers/tree.js"

isolateGit()
beforeEach(() => { vi.stubEnv("CODEGRAPH_HOME", tree({})) })

function client(root: string, live?: LiveIndex) {
  const tools = new ProjectTools({ root }, live)
  return (tool: ToolName, args: unknown = {}, error = false) => {
    const result = tools.prepare(tool, args)
    const data = JSON.parse(result.text)
    expect(result.isError, result.text.slice(0, 250)).toBe(error)
    expect(!!data.error).toBe(error)
    result.delivered()
    return data
  }
}

const program = "function tax() { return 1 }\nfunction price() { return tax() + 2 }\nprice()"
test("an inherited interface method connects the script to its result only through a possible link", () => {
  const call = client(tree({ "ui.ts": [
    "interface Action { run(): void }",
    "class Base { run() { save() } }",
    "class Editor extends Base implements Action {}",
    "function button(action: Action) { action.run() }",
    "function save() {}",
    "button(new Editor())",
  ].join("\n") }))
  const from = "ui.ts#button", middle = "ui.ts#Base.run", to = "ui.ts#save"
  expect(call("function", { id: middle, fields: ["callers"] }).callers).toMatchObject([
    { id: from, lines: [4], reason: "dispatch", certainty: "unsure" },
  ])
  expect(call("trail", { from, to })).toMatchObject({
    found: true, certainty: "unsure", steps: [{ id: from }, { id: middle }, { id: to }],
  })
  const radius = call("blast_radius", { target: to })
  expect(radius.summary).toMatchObject({ entryPoints: 1, unsureEntryPoints: 1 })
  expect(radius.hint).toBeUndefined()
  const sure = call("blast_radius", { target: to, include_unsure: false })
  expect(sure.summary.entryPoints).toBe(0)
  expect(sure.hint).toMatch(/include_unsure/)
})

test("a session with all six tools changes neither the project nor the application data by default", () => {
  const root = tree({ "shop.js": program })
  const call = client(root)
  const overview = call("overview")
  expect(overview).toMatchObject({ rebuilt: true, summary: { files: 1, functions: 2, entryPoints: 1 } })
  expect(overview.v).toBeTruthy()
  const id = call("find", { query: "tax" }).results[0].id
  expect(call("blast_radius", { target: "tax" })).toMatchObject({ v: overview.v, targets: [id], summary: { entryPoints: 1 } })
  expect(call("function", { id }).code).toBeUndefined()
  expect(call("function", { id, code: true }).code).toBe(program.split("\n")[0])
  const path = call("trail", { from: "price", to: "tax" })
  expect(path).toMatchObject({ found: true, certainty: "sure", steps: [{ id: "shop.js#price" }, { id }] })
  const changes = call("changes")
  expect(changes).toMatchObject({ base: { kind: "session" }, nodes: [], files: [] })
  expect(changes.since).toMatch(/first read.*\d\d:\d\d:\d\d/)
  expect(readdirSync(root)).toEqual(["shop.js"])
  expect(readFileSync(join(root, "shop.js"), "utf8")).toBe(program)
  expect(readdirSync(process.env.CODEGRAPH_HOME!)).toEqual([])
})

test("an awaited import connects the actual caller to the exported function in both directions", () => {
  const root = tree({
    "cli.ts": "async function start() {\n  const { run } = await import('./server.js')\n  await run()\n}\nstart()",
    "server.ts": "export async function run() {}",
  })
  const call = client(root)
  const from = "cli.ts#start", to = "server.ts#run"
  expect(call("trail", { from, to, include_unsure: false })).toMatchObject({
    found: true, certainty: "sure", steps: [{ id: from }, { id: to, via: { kind: "call", line: 3 } }],
  })
  expect(call("blast_radius", { target: to }).callers[0]).toMatchObject({ id: from, distance: 1 })
  writeFileSync(join(root, "cli.ts"), "async function start() { await import('./server.js') }\nstart()")
  expect(call("trail", { from, to })).toMatchObject({ rebuilt: true, found: false })
})

test("absolute source lines, complete UTF-8 lines, defaults and resumption", () => {
  const lines = ["", "", "function show() {", ...Array(128).fill("  // 🟢 целая строка"), "}"]
  const call = client(tree({ "a.ts": lines.join("\r\n") }))
  const id = "a.ts#show"
  const first = call("function", { id, code: true })
  expect(first).toMatchObject({ fromLine: 3, truncated: true, nextLine: 123 })
  expect(first.code).toBe(lines.slice(2, 122).join("\n"))
  const rest = call("function", { id, code: true, from_line: first.nextLine })
  expect(rest.code).toBe(lines.slice(122).join("\n"))
  expect(rest.truncated).toBe(false)
  expect(call("function", { id, code: true, max_lines: 1 }).code).toBe(lines[2])
  expect(call("function", { id, code: true, from_line: 2 }, true).error).toMatch(/from_line/)
  expect(call("function", { id, max_lines: 2 }, true).error).toMatch(/code/)
})

test("a giant source line never produces a broken response or a continuation loop", () => {
  const call = client(tree({ "a.ts": `function x() {\n  // ${"λ".repeat(20_000)}\n}` }))
  const id = "a.ts#x"
  const first = call("function", { id, code: true })
  expect(first).toMatchObject({ code: "function x() {", nextLine: 2 })
  expect(call("function", { id, code: true, from_line: 2 }, true).error).toMatch(/too long/)
  expect(call("function", { id }).signature).toContain("x")
})

test("unknown, ambiguous and invalid inputs give bounded errors with useful alternatives", () => {
  const call = client(tree(Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`${i}.ts`, "export function save() {}"]))))
  const many = call("blast_radius", { target: "save" }, true)
  expect(many.candidates).toHaveLength(20)
  expect(many.candidates[0]).toMatchObject({ id: "0.ts#save", line: 1 })
  expect(call("function", { id: "save" }, true).error).toMatch(/find/)
  expect(call("trail", { from: "no_such_function" }, true).error).toMatch(/find/)
  expect(call("find", { query: "save", limit: 30 }).results).toHaveLength(30)
  expect(call("find", { query: "save", limit: 51 }, true).error).toMatch(/limit/)
  expect(call("overview", { max_bytes: 1999 }, true).error).toMatch(/max_bytes/)
  expect(call("blast_radius", { target: "save", max_bytes: 48001 }, true).error).toMatch(/max_bytes/)
  expect(call("function", { id: "0.ts#save", path: "extra" }, true).error).toMatch(/path/)
  expect(call("trail", { from: "save", to: "save", depth: 0 }, true).error).toMatch(/depth/)
})

test("a cursor never follows different arguments or a new version, even after a failed rebuild", () => {
  const code = ["function sum() {}", ...Array.from({ length: 120 }, (_, i) => `function n${i}(){sum()}`)].join("\n")
  const root = tree({ "a.ts": code })
  const call = client(root)
  const args = { target: "sum", max_bytes: 2_000 }
  const { nextCursor: cursor } = call("blast_radius", args)
  expect(cursor).toBeTruthy()
  expect(call("blast_radius", { ...args, cursor, include_unsure: true }, true).error).toMatch(/without cursor/)
  const config = join(root, "codegraph.config.json")
  writeFileSync(config, "{")
  expect(call("blast_radius", args, true).error).toContain("codegraph.config.json")
  writeFileSync(config, "{}")
  expect(call("blast_radius", { ...args, cursor }, true).error).toMatch(/without cursor/)
  expect(call("blast_radius", args).callers.length).toBeGreaterThan(0)
  writeFileSync(join(root, "a.ts"), "function other() {}")
  expect(call("blast_radius", { ...args, cursor }, true).error).toMatch(/without cursor/)
})

test("a move, another move, a rename, and a never-seen id give distinguishable answers", () => {
  const root = tree({ "a.ts": "function run() {}", "stable.ts": "function known() {}" })
  const call = client(root)
  const id = "a.ts#run"
  call("function", { id })
  renameSync(join(root, "a.ts"), join(root, "b.ts"))
  expect(call("function", { id })).toMatchObject({ id: "b.ts#run", movedFrom: id, rebuilt: true, note: "a.ts#run is now b.ts#run" })
  renameSync(join(root, "b.ts"), join(root, "c.ts"))
  expect(call("blast_radius", { target: [id, "known"] })).toMatchObject({
    targets: ["c.ts#run", "stable.ts#known"], movedFrom: id, rebuilt: true,
  })
  const trail = call("trail", { from: id })
  expect(trail.order).toMatch(/Static order/)
  expect(trail.note).toContain("c.ts#run")
  writeFileSync(join(root, "c.ts"), "function renamed() {}")
  const renamed = call("function", { id }, true)
  expect(renamed).toMatchObject({ rebuilt: true, candidates: [{ id: "c.ts#renamed" }] })
  expect(renamed.error).toMatch(/rebuilt.*find/)
  expect(call("function", { id: "x.ts#never" }, true).error).toMatch(/No match/)
  writeFileSync(join(root, "c.ts"), "")
  expect(call("function", { id: "c.ts#renamed" }, true).error).toMatch(/rebuilt/)
})

test("a reused id resolves to the current method and warns only on the first delivered request", () => {
  const a = "static read() { return 1 }", b = "read() { return 2 }"
  const root = tree({ "a.ts": `class Cache {\n${a}\n${b}\n}` })
  const tools = new ProjectTools({ root })
  const id = "a.ts#Cache.read"
  const first = tools.prepare("function", { id })
  expect(JSON.parse(first.text).sameName.map((n: any) => n.id)).toEqual([id, id + "~2"])
  first.delivered()
  writeFileSync(join(root, "a.ts"), `class Cache {\n${b}\n${a}\n}`)
  const cancelled = tools.prepare("function", { id })
  expect(JSON.parse(cancelled.text).reused).toBe(id + "~2")
  const delivered = tools.prepare("function", { id })
  expect(JSON.parse(delivered.text)).toMatchObject({ id, reused: id + "~2", rebuilt: true })
  expect(JSON.parse(delivered.text).signature).not.toMatch(/static/)
  delivered.delivered()
  const repeat = JSON.parse(tools.prepare("function", { id }).text)
  expect(repeat.reused).toBeUndefined()
  expect(repeat.rebuilt).toBeUndefined()
})

test("two identical signatures matched only by order require an explicit choice", () => {
  const root = tree({ "f.js": "function read(){return 1}\nfunction read(){return 2}" })
  const call = client(root)
  const id = "f.js#read"
  call("function", { id })
  writeFileSync(join(root, "f.js"), "function read(){return 33}\nfunction read(){return 44}")
  const ambiguous = call("function", { id }, true)
  expect(ambiguous.error).toMatch(/ambiguous/)
  expect(ambiguous.candidates.map((n: any) => n.id)).toEqual([id, id + "~2"])
  expect(call("function", { id }).id).toBe(id)
})

test("bulk moves and reuse notices travel on the page of their targets without shifting the cursor", () => {
  const names = Array.from({ length: 48 }, (_, n) => "value" + n)
  const methods = (reverse: boolean) => "class Cache {\n" + names.map(name => {
    const pair = [`static ${name}(){ return 1 }`, `${name}(){ return 2 }`]
    return (reverse ? pair.reverse() : pair).join("\n")
  }).join("\n") + "\n}"
  const root = tree({ "earlier.ts": names.map(n => `export function ${n}(){return 0}`).join("\n"), "cache.ts": methods(false) })
  const call = client(root)
  call("overview")
  renameSync(join(root, "earlier.ts"), join(root, "later.ts"))
  writeFileSync(join(root, "cache.ts"), methods(true))
  const target = names.flatMap(n => [`earlier.ts#${n}`, `cache.ts#Cache.${n}`])
  const ids: string[] = [], moves: string[] = [], reuses: string[] = []
  let cursor: string | undefined
  do {
    const page = call("blast_radius", { target, cursor, max_bytes: 2_000 })
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2_000)
    ids.push(...page.targets)
    for (const r of page.redirects ?? []) {
      expect(page.targets).toContain(r.id)
      moves.push(r.movedFrom)
    }
    for (const r of page.reused ?? []) {
      expect(page.targets).toContain(r.id)
      reuses.push(r.id)
    }
    cursor = page.nextCursor
  } while (cursor)
  expect(ids).toEqual(target.map(id => id.replace("earlier", "later")))
  expect(moves).toEqual(names.map(n => `earlier.ts#${n}`))
  expect(reuses).toEqual(names.map(n => `cache.ts#Cache.${n}`))
})

test("find and trail disambiguate names even when only one result is selected", () => {
  const call = client(tree({ "a.ts": "class Cache { static read() {} read() {} }" }))
  const id = "a.ts#Cache.read"
  for (const result of [call("find", { query: id, limit: 1 }), call("trail", { from: id })]) {
    expect(result.sameName.map((n: any) => n.id)).toEqual([id, id + "~2"])
  }
})

test("two changes during indexing are visible to the caller", () => {
  const root = tree({ "shop.js": program })
  let i = 0
  const live = new LiveIndex({ root }, () => {
    const graph = indexProject(root)
    writeFileSync(join(root, "shop.js"), program + " ".repeat(++i))
    return graph
  })
  const answer = client(root, live)("overview")
  expect(i).toBe(2)
  expect(answer.unsettled).toBe(true)
  expect(answer.retry).toMatch(/repeat/i)
})

test("session, snapshot name, explicit snapshot, bad bases and graph paths outside Git", () => {
  const root = tree({ "shop.js": program })
  const call = client(root)
  call("find", { query: "tax" })
  writeFileSync(join(root, "shop.js"), program.replace("1", "7"))
  expect(call("changes").nodes).toContainEqual(expect.objectContaining({ id: "shop.js#tax", status: "changed" }))
  const graph = indexProject(root)
  const snap = saveSnapshot(root, graph, "saved")
  for (const base of [undefined, "snapshot:saved", "saved"]) {
    expect(call("changes", { base })).toMatchObject({ base: { kind: "snapshot", id: snap.id }, nodes: [] })
  }
  expect(call("changes", { base: "session" }).nodes).toHaveLength(1)
  const file = join(tree({ "graph.json": JSON.stringify(graph) }), "graph.json")
  for (const base of ["bad", "snapshot:bad", file]) {
    expect(call("changes", { base }, true)).toMatchObject({ error: expect.stringMatching(/revision.*snapshot.*session/), snapshots: ["saved"] })
  }
  for (const base of ["x".repeat(201), "hi\nthere", "x\0"]) expect(call("changes", { base }, true).error).toMatch(/base/)
})

test("Git defaults, HEAD~1 and a flag-like name are resolved using the CLI rules", () => {
  const r = repo({ "shop.js": program })
  const first = r.git("rev-parse", "HEAD")
  const call = client(r.root)
  expect(call("changes", {}, true).error).toMatch(/revision/)
  r.write({ "shop.js": program.replace("1", "5") })
  const next = r.commit("Changed tax")
  expect(call("changes").base.id).toBe(first)
  r.write({ "shop.js": program.replace("1", "8") })
  expect(call("changes").base.id).toBe(next)
  const report = call("changes", { base: "HEAD~1" })
  expect(report.base.id).toBe(first)
  expect(report.nodes).toContainEqual(expect.objectContaining({ id: "shop.js#tax" }))
  expect(call("changes", { base: "--help" }, true).snapshots).toEqual([])
})
