import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { activityFile, readActivity } from "../../src/mcp/activity.js"
import { LiveIndex } from "../../src/mcp/live.js"
import { ProjectTools } from "../../src/mcp/tools.js"
import { tree } from "../core/helpers/tree.js"

const sources = {
  "lib/main.ts": "function send() {}\r\nsend() // send() x.y()\r\n// xAy()\r\n// FROM_UI",
  "lib/sub/a.js": "function sendAll() {}\n// x.y() FROM_UI",
  "lib-extra/b.ts": "// x.y()",
}
function client(root: string, activity = false, live = new LiveIndex({ root })) {
  const tools = new ProjectTools({ root, activity }, live)
  return (args: object, error = false) => {
    const result = tools.prepare("find", args)
    expect(result.isError, result.text.slice(0, 300)).toBe(error)
    result.delivered()
    return JSON.parse(result.text)
  }
}

test("one version check covers ordered symbol groups, empty hits, repeats and location-only fallback", () => {
  const root = tree(sources), live = new LiveIndex({ root })
  const read = vi.spyOn(live, "read"), find = client(root, false, live)
  const queries = ["send", "unknownSymbol", "FROM_UI", "sendAll", "send"]
  const batch = find({ queries })
  expect(read).toHaveBeenCalledTimes(1)
  expect(batch.rebuilt).toBe(true)
  expect(batch.groups).toHaveLength(queries.length)
  for (const i of [0, 1, 3, 4]) {
    const single = find({ query: queries[i] })
    expect(batch.groups[i]).toEqual({ total: single.total, results: single.results })
    expect(single.v).toBe(batch.v)
  }
  expect(batch.groups[1]).toEqual({ total: 0, results: [] })
  expect(batch.files).toEqual(["lib/main.ts", "lib/sub/a.js"])
  expect(batch.groups[2]).toEqual({ mode: "text", total: 2,
    results: [{ file: 1, line: 4, column: 4 }, { file: 2, line: 2, column: 10 }] })
  const explicit = find({ queries, mode: "symbol" })
  expect(explicit.files).toBeUndefined()
  expect(explicit.groups[2]).toEqual({ total: 0, results: [] })
})

test("batched literal search shares the paths of quoted files and preserves single-query evidence", () => {
  const find = client(tree(sources))
  const queries = ["send()", "x.y()", "missing", "FROM_UI", "x.y()"]
  const scope = { mode: "text", path: ".\\lib\\" }
  const result = find({ ...scope, queries })
  expect(result).toMatchObject({ mode: "text", files: ["lib/main.ts", "lib/sub/a.js"] })
  expect(result.groups.map((g: any) => g.total)).toEqual([2, 2, 0, 2, 2])
  for (const [i, query] of queries.entries()) {
    const group = result.groups[i]
    expect(group.results.map((hit: any) => ({ ...hit, file: result.files[hit.file - 1], type: "text" })))
      .toEqual(find({ ...scope, query }).results)
  }
  expect(result.nextCursor).toBeUndefined()
})

test("each cursor resumes every group without skipping or repeating results under a tight UTF-8 budget", () => {
  const lines = Array.from({ length: 18 }, (_, i) => "// 🌿 " + "🐱".repeat(95) + " item " + i + (i % 2 ? " yes" : ""))
  const root = tree({ "a.ts": lines.join("\n"), "sub/b.js": "// item yes\n// one" })
  const find = client(root)
  const args = { queries: ["item", "yes", "nothing", "one"], mode: "text", limit: 3, max_bytes: 2000 }
  const expected = args.queries.map(query => find({ query, mode: args.mode, max_bytes: 48000 }).results)
  const collected = expected.map(() => [] as any[])
  const first = find(args)
  expect(first.nextCursor).toBeTruthy()
  let page = first
  for (let i = 0; ; i++) {
    expect(i).toBeLessThan(32)
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(args.max_bytes)
    const files = new Set<string>()
    let remaining = 0
    for (const [j, group] of page.groups.entries()) {
      expect(group.total).toBe(expected[j].length)
      expect(group.results.length).toBeLessThanOrEqual(args.limit)
      for (const hit of group.results) {
        const file = page.files[hit.file - 1]
        files.add(file)
        collected[j].push({ ...hit, file, type: "text" })
      }
      remaining += group.total - collected[j].length
    }
    expect(files.size).toBeGreaterThan(0)
    expect(new Set(page.files)).toEqual(files)
    expect(page.remaining?.results ?? 0).toBe(remaining)
    if (!page.nextCursor) break
    page = find({ ...args, cursor: page.nextCursor })
  }
  expect(collected).toEqual(expected)
  const cursor = first.nextCursor
  for (const change of [{ queries: args.queries.slice().reverse() }, { limit: 2 }, { path: "sub" }, { cursor: cursor + "!" }]) {
    expect(find({ ...args, cursor, ...change }, true).error).toMatch(/cursor/)
  }
  writeFileSync(join(root, "a.ts"), "// changed")
  expect(find({ ...args, cursor }, true).error).toMatch(/cursor/)
})

test("symbol batches keep duplicate declarations and paginate each term separately", () => {
  const find = client(tree({ "a.ts": "class A {\n  static run() {}\n  run() {}\n}\nfunction runner() {}" }))
  const args = { queries: ["run", "runner"], mode: "symbol", limit: 1 }
  const first = find(args)
  expect(first.groups.map((g: any) => g.results.length)).toEqual([1, 1])
  expect(first.sameName).toEqual(find({ query: "run", limit: 1 }).sameName)
  expect(first.nextCursor).toBeTruthy()
  const second = find({ ...args, cursor: first.nextCursor })
  expect(second.groups[1].results).toEqual([])
  expect(second.groups[0].results[0].id).not.toBe(first.groups[0].results[0].id)
})

test("grouped searches validate the whole batch before indexing and protect literals in the activity log", () => {
  vi.stubEnv("CODEGRAPH_HOME", tree({}))
  const root = tree(sources), find = client(root, true)
  for (const invalid of [{}, { queries: [] }, { queries: Array(11).fill("x") }, { query: "send", queries: ["send"] },
    { queries: ["send", "  "] }, { queries: ["send"], path: "lib" },
    { queries: ["send", "a\nb"], mode: "text" }, { queries: ["x".repeat(201)], mode: "text" }]) {
    expect(find(invalid, true).v).toBeNull()
  }
  const queries = ["FROM_UI", "x.y()"]
  expect(find({ mode: "text", queries, path: "../" }, true).error).toMatch(/indexed/)
  find({ queries, mode: "text", path: "lib" })
  find({ queries: ["send", "FROM_UI"] })
  find({ queries: ["send", "sendAll"], mode: "symbol" })
  const entries = readActivity(root).entries
  expect(entries.at(-3)).toMatchObject({ files: 2, ids: [], args: { mode: "text", path: "lib" } })
  expect(entries.at(-2)?.files).toBe(2)
  expect(entries.at(-1)?.args.queries).toEqual(["send", "sendAll"])
  expect(readFileSync(activityFile(root), "utf8")).not.toMatch(/FROM_UI|x\.y\(\)|xAy/)
})

test("duplicate notices fit even on packed symbol pages", () => {
  const code = Array.from({ length: 25 }, (_, i) => "class A" + i + " { static run() {} run() {} }").join("\n")
  const find = client(tree({ "a.ts": code }))
  for (let max_bytes = 2000; max_bytes < 2120; max_bytes += 13) {
    const result = find({ queries: ["run", "run"], max_bytes })
    expect(result.nextCursor).toBeTruthy()
    expect(result.sameNameTotal).toBeGreaterThan(0)
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(max_bytes)
  }
})
