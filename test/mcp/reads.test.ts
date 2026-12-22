import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { activityFile, readActivity } from "../../src/mcp/activity.js"
import { LiveIndex } from "../../src/mcp/live.js"
import { ProjectTools } from "../../src/mcp/tools.js"
import { tree } from "../core/helpers/tree.js"

const file = "src/calc.ts", id = file + "#tax"
const lines = ["// header", "", "// skip", "export function tax() {", '\treturn "🌿\\n"', "}", "// end"]
const fixture = () => tree({ [file]: lines.join("\r\n") + "\r\n", "other.js": "function run() {}" })
const reads = [{ file, to_line: 2 }, { id }, { file, from_line: 7 }, { id: "other.js#run" }]

function read(tools: ProjectTools, args: object, error = false) {
  const result = tools.prepare("function", args)
  expect(result.isError, result.text.slice(0, 300)).toBe(error)
  result.delivered()
  return result.text
}

// Source lines may themselves be blank or look like JSON. Only their count frames the next header.
function decode(text: string) {
  const rows = text.split("\n")
  const header = JSON.parse(rows.shift()!)
  const reads = Array.from({ length: header.count }, () => {
    const span = JSON.parse(rows.shift()!)
    const count = span.toLine === undefined ? 0 : span.toLine - span.fromLine + 1
    const code = rows.splice(0, count)
    expect(code).toHaveLength(count)
    return { ...span, code }
  })
  expect(rows).toEqual([])
  return { ...header, reads }
}

test("one function request reads disjoint ranges and ids in order, with one index check", () => {
  const root = fixture(), live = new LiveIndex({ root })
  const checked = vi.spyOn(live, "read"), tools = new ProjectTools({ root }, live)
  const json = JSON.parse(read(tools, { reads, numbered: true }))
  expect(checked).toHaveBeenCalledTimes(1)
  expect(json).toEqual({ v: expect.any(String), rebuilt: true, reads: [
    { file, id: file + "#<module>", fromLine: 1, toLine: 2, code: "1: // header\n2: ", truncated: false },
    { id, fromLine: 4, toLine: 6, code: "4: " + lines[3] + "\n5: " + lines[4] + "\n6: }", truncated: false },
    { file, id: file + "#<module>", fromLine: 7, toLine: 7, code: "7: // end", truncated: false },
    { id: "other.js#run", fromLine: 1, toLine: 1, code: "1: function run() {}", truncated: false },
  ] })
  const source = read(tools, { reads, format: "source", numbered: true })
  expect(source).not.toMatch(/#<module>|skip|\\treturn/)
  expect(decode(source)).toEqual({ v: json.v, count: 4, reads: [
    { file, fromLine: 1, toLine: 2, code: ["1 // header", "2 "], truncated: false },
    { id, fromLine: 4, toLine: 6, code: ["4 " + lines[3], "5 " + lines[4], "6 }"], truncated: false },
    { file, fromLine: 7, toLine: 7, code: ["7 // end"], truncated: false },
    { id: "other.js#run", fromLine: 1, toLine: 1, code: ["1 function run() {}"], truncated: false },
  ] })
})

test("source format works for a single id or file and frames blank and JSON-looking lines", () => {
  const tools = new ProjectTools({ root: tree({ [file]: lines.join("\n"), "a.js": 'const x = \x60\n\n{"count":2}\n\x60' }) })
  expect(decode(read(tools, { id, format: "source" }))).toMatchObject({
    rebuilt: true, count: 1, reads: [{ id, code: lines.slice(3, 6).map((line, i) => (4 + i) + " " + line) }],
  })
  expect(decode(read(tools, { file: "a.js", format: "source", numbered: false, from_line: 2, to_line: 3 })))
    .toMatchObject({ count: 1, reads: [{ file: "a.js", code: ["", '{"count":2}'] }] })
  const mixed = decode(read(tools, { reads: [{ file, from_line: 2, to_line: 2 }, { id }], format: "source", numbered: false }))
  expect(mixed.reads.map((s: any) => s.code)).toEqual([[""], lines.slice(3, 6)])
  expect(JSON.parse(read(tools, { id, format: "json", fields: ["code"] })).code).toBe(lines.slice(3, 6).join("\n"))
})

test("all reads share one line budget, even when fewer lines than spans fit", () => {
  const content = Array.from({ length: 240 }, (_, i) => "// " + (i + 1))
  const tools = new ProjectTools({ root: tree({ [file]: content.join("\n") }) })
  const reads = [{ file, to_line: 100 }, { file, from_line: 131 }]
  const result = JSON.parse(read(tools, { reads }))
  expect(result.reads).toMatchObject([
    { fromLine: 1, toLine: 60, truncated: true, nextLine: 61 },
    { fromLine: 131, toLine: 190, truncated: true, nextLine: 191 },
  ])
  const small = decode(read(tools, { reads, max_lines: 1, format: "source" }))
  expect(small.reads).toMatchObject([
    { code: ["1 // 1"], truncated: true, nextLine: 2 },
    { code: [], truncated: true, nextLine: 131 },
  ])
  const full = JSON.parse(read(tools, { reads, max_lines: 210 }))
  expect(full.reads.every((span: any) => !span.truncated)).toBe(true)
})

test.each(["source", "json"])("%s stays within the UTF-8 budget and resumes each range exactly", format => {
  const content = Array.from({ length: 50 }, (_, i) => "// " + i + '🪴\\"'.repeat(36))
  const tools = new ProjectTools({ root: tree({ [file]: content.join("\n") }) })
  const collected: string[][] = [[], []]
  let pending = [{ file, from_line: 1, to_line: 15 }, { file, from_line: 23, to_line: 50 }]
  while (pending.length) {
    const text = read(tools, { reads: pending, format, max_bytes: 2000, numbered: false })
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2000)
    const { reads } = format === "source" ? decode(text) : JSON.parse(text)
    const next = []
    let received = 0
    for (const [i, span] of reads.entries()) {
      const actual = format === "source" ? span.code : span.toLine ? span.code.split("\n") : []
      expect(span.fromLine).toBe(pending[i].from_line)
      collected[span.fromLine < 23 ? 0 : 1].push(...actual)
      received += actual.length
      if (span.truncated) {
        expect(span.nextLine).toBe(span.fromLine + actual.length)
        next.push({ ...pending[i], from_line: span.nextLine })
      }
    }
    expect(received).toBeGreaterThan(0)
    pending = next
  }
  expect(collected).toEqual([content.slice(0, 15), content.slice(22)])
  const huge = new ProjectTools({ root: tree({ [file]: "// " + "x".repeat(4000) }) })
  expect(JSON.parse(read(huge, { reads: [{ file }], max_bytes: 2000, format }, true)).error).toMatch(/too long.*max_bytes/)
})

test("invalid batches fail as JSON without leaking a valid sibling or dropping non-source fields", () => {
  const tools = new ProjectTools({ root: fixture() })
  for (const args of [
    { reads: [] }, { reads: [...reads, { id }] }, { reads, id }, { reads, file }, { reads, from_line: 1 }, { reads, to_line: 2 },
    { reads, fields: ["callers"] }, { reads, code: false }, { reads: [{}] }, { reads: [{ file, id }] },
    { reads: [{ file, fields: ["calls"] }] }, { reads: [{ file, from_line: 5, to_line: 3 }] }, { id, code: false },
    { id, fields: ["code", "calls"] }, { file, format: "raw" },
  ]) {
    const error = JSON.parse(read(tools, { format: "source", ...args }, true))
    expect(error.v).toBeNull()
  }
  for (const invalid of [{ file: "../source.ts" }, { file: join(file, "missing") }, { id: "tax" }, { id, from_line: 3 }]) {
    const text = read(tools, { reads: [{ file, to_line: 1 }, invalid], format: "source" }, true)
    expect(JSON.parse(text).error).toMatch(/reads\[1\]/)
    expect(text).not.toContain("// header")
  }
})

test("a stale file fails the entire batch, even for cached results and mixed lookups", () => {
  const root = fixture(), live = new LiveIndex({ root })
  vi.spyOn(live, "read").mockReturnValue(live.read())
  writeFileSync(join(root, "other.js"), "// changed")
  const tools = new ProjectTools({ root }, live)
  for (const result of [
    tools.prepare("function", { reads, format: "source" }),
    tools.prepare("find", { queries: ["header", "run"], mode: "text" }),
  ]) {
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.text).error).toMatch(/source changed/i)
    expect(result.text).not.toMatch(/\/\/ header|function run\(\)|\/\/ changed/)
  }
})

test("compact headers retain duplicate, move and reuse notices until delivery", () => {
  const a = "  static load() { return 1 }", b = "  load() { return 2 }"
  const root = tree({ "a.ts": "class Data {\n" + a + "\n" + b + "\n}" })
  const tools = new ProjectTools({ root })
  const id = "a.ts#Data.load", args = { reads: [{ id }, { id }], format: "source" }
  expect(decode(read(tools, args)).sameName).toHaveLength(2)
  writeFileSync(join(root, "a.ts"), "class Data {\n" + b + "\n" + a + "\n}")
  expect(decode(tools.prepare("function", args).text).reused).toBe(id + "~2")
  expect(decode(read(tools, args))).toMatchObject({ rebuilt: true, reused: id + "~2", reads: [{ id }, { id }] })
  expect(decode(read(tools, args)).reused).toBeUndefined()
  renameSync(join(root, "a.ts"), join(root, "moved.ts"))
  expect(decode(read(tools, args))).toMatchObject({ movedFrom: id, reads: [{ id: "moved.ts#Data.load" }, { id: "moved.ts#Data.load" }] })
})

test("activity records the source reply size and distinct nodes without the source body", () => {
  vi.stubEnv("CODEGRAPH_HOME", tree({}))
  const root = fixture(), tools = new ProjectTools({ root, activity: true })
  const source = read(tools, { reads, format: "source" })
  const log = readActivity(root).entries
  expect(log).toHaveLength(1)
  expect(log[0]).toMatchObject({ bytes: Buffer.byteLength(source), files: 2, ids: [file + "#<module>", id, "other.js#run"] })
  expect(log[0].args.reads).toEqual([file, id, file, "other.js#run"])
  expect(readFileSync(activityFile(root), "utf8")).not.toMatch(/🌿|header|function run|skip/)
})
