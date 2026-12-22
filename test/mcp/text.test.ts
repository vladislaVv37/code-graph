import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { activityFile, readActivity } from "../../src/mcp/activity.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { LiveIndex } from "../../src/mcp/live.js"
import { ProjectTools } from "../../src/mcp/tools.js"
import { tree } from "../core/helpers/tree.js"

const files = {
  "a.ts": "export function compute(n: number) { return n }\n",
  "src/model.ts": "export const MATCHES_LIMIT = 19999\r\nlet count = 10\r\nif (count >= MATCHES_LIMIT) count++",
  "src/sub/other.js": "// MATCHES_LIMIT\nconst str = 'x.y()'\nconst other = 'xAy()'\n",
  "src-more/other.ts": "// MATCHES_LIMIT\n",
}
function client(root: string, activity = false) {
  const tools = new ProjectTools({ root, activity })
  return (args: object, error = false) => {
    const result = tools.prepare("find", args)
    expect(result.isError, result.text.slice(0, 250)).toBe(error)
    result.delivered()
    return JSON.parse(result.text)
  }
}

test("symbol search can fall back to literal locations without exposing code", () => {
  const find = client(tree(files))
  const name = find({ query: "compute" })
  expect(name.results[0]).toMatchObject({ type: "node", id: "a.ts#compute" })
  expect(name.mode).toBeUndefined()
  const miss = find({ query: "MATCHES_LIMIT" })
  expect(miss).toMatchObject({ mode: "text", total: 4, v: name.v })
  expect(miss.results.every((r: any) => !("text" in r))).toBe(true)
  expect(miss.results[0]).toMatchObject({ type: "text", file: "src-more/other.ts", line: 1 })
  expect(find({ query: "MATCHES_LIMIT", mode: "symbol" }).results).toEqual([])
  expect(find({ query: "nothing_matches_this" }).results).toEqual([])
})

test("literal search finds constants, expressions and variables once per matching line with exact scope", () => {
  const find = client(tree(files))
  const search = (query: string, path?: string) => find({ query, mode: "text", path })
  const hit = search("MATCHES_LIMIT", "src/")
  expect(hit.total).toBe(3)
  expect(search("MATCHES_LIMIT", "./").total).toBe(4)
  expect(hit.results[0]).toMatchObject({ file: "src/model.ts", line: 1, column: 14, text: "export const MATCHES_LIMIT = 19999" })
  expect(search("count", ".\\src\\model.ts").results.map((r: any) => r.line)).toEqual([2, 3])
  expect(search("count >= MATCHES_LIMIT").results[0].text).toBe("if (count >= MATCHES_LIMIT) count++")
  expect(search("x.y()").total).toBe(1)
  expect(search("matches_limit").total).toBe(0)
  expect(search("compute").results[0].text).toContain("function compute")
  for (const query of ["\n", "one\ntwo", "a".repeat(201)]) expect(find({ query, mode: "text" }, true).error).toMatch(/query/i)
  expect(find({ query: "x", path: "src" }, true).error).toMatch(/mode/)
})

test("text cursors keep the line count and progress within both byte and result limits", () => {
  const lines = Array.from({ length: 47 }, (_, i) => "// " + "🐱".repeat(178) + "match" + i + " done")
  const root = tree({ "large.ts": lines.join("\r\n") })
  const find = client(root)
  const args = { mode: "text", query: "match", limit: 4, max_bytes: 2000 }
  const first = find(args)
  expect(first.nextCursor).toBeTruthy()
  expect(first.results.length).toBeLessThan(args.limit)
  const seen = []
  let part = first
  for (;;) {
    expect(part.total).toBe(lines.length)
    expect(Buffer.byteLength(JSON.stringify(part))).toBeLessThanOrEqual(args.max_bytes)
    for (const result of part.results) {
      expect(result.text).toContain("match" + (result.line - 1))
      expect(result.text).not.toMatch(/[\ud800-\udfff]/u)
      seen.push(result.line)
    }
    expect(seen.length + (part.remaining?.results ?? 0)).toBe(lines.length)
    if (!part.nextCursor) break
    part = find({ ...args, cursor: part.nextCursor })
  }
  expect(seen).toEqual(lines.map((_, i) => i + 1))
  expect(find({ ...args, limit: 1, max_bytes: 16000 }).results).toHaveLength(1)
  const cursor = first.nextCursor
  for (const change of [{ limit: 5 }, { query: "else" }, { cursor: cursor + "!" }, { mode: "symbol" }]) {
    expect(find({ ...args, cursor, ...change }, true).error).toMatch(/cursor/i)
  }
  writeFileSync(join(root, "large.ts"), "// match changed")
  expect(find({ ...args, cursor }, true).error).toMatch(/cursor/i)
  expect(find(args)).toMatchObject({ total: 1, results: [{ text: "// match changed" }] })
})

test("only indexed files are searched and logged text searches omit queries and source", () => {
  vi.stubEnv("CODEGRAPH_HOME", tree({}))
  const root = tree({ ".gitignore": "ignored.ts", "ignored.ts": "// hidden", "unused.d.ts": "// hidden",
    "node_modules/pkg/index.js": "// hidden", "file.min.js": "hidden", ".env": "hidden",
    "main.js": "// private text search here" })
  const find = client(root, true)
  expect(find({ query: "hidden", mode: "text" }).total).toBe(0)
  for (const path of ["ignored.ts", ".env", "../", "file.min.js", join(root, "main.js")]) {
    expect(find({ query: "hidden", mode: "text", path }, true).error).toMatch(/indexed/)
  }
  expect(find({ query: "private text", mode: "text" }).total).toBe(1)
  expect(readFileSync(activityFile(root), "utf8")).not.toMatch(/private text|search here|hidden/)
  expect(readActivity(root).entries.at(-1)).toMatchObject({ files: 1, ids: [], args: { mode: "text" } })
})

test("uncached files are searched too and scanned text stays out of session graphs", () => {
  const root = tree(files)
  const live = new LiveIndex({ root }, (dir, options) => indexProject(dir, {
    onSource(path, text) { if (!path.endsWith("model.ts")) options?.onSource?.(path, text) },
  }))
  const tools = new ProjectTools({ root }, live)
  const response = tools.prepare("find", { mode: "text", query: "MATCHES_LIMIT" })
  expect(JSON.parse(response.text).total).toBe(4)
  expect(live.read().sources.has("src/model.ts")).toBe(false)
  expect(live.read().sources.has("a.ts")).toBe(true)
  expect(JSON.stringify(live.session)).not.toContain("export const MATCHES_LIMIT = 19999")
})
