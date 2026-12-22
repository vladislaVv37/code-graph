import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { activityFile, readActivity } from "../../src/mcp/activity.js"
import { LiveIndex } from "../../src/mcp/live.js"
import { ProjectTools } from "../../src/mcp/tools.js"
import { tree } from "../core/helpers/tree.js"

function client(root: string, activity = false, live?: LiveIndex) {
  const tools = new ProjectTools({ root, activity }, live)
  return (args: object, error = false) => {
    const result = tools.prepare("function", args)
    expect(result.isError, result.text.slice(0, 200)).toBe(error)
    result.delivered()
    return JSON.parse(result.text)
  }
}

const lines = [
  "export const HEADER = 28",
  "",
  "export function calculate() {",
  "  return helper(HEADER)",
  "}",
  "function helper(n: number) { return n }",
  "calculate()",
]
const file = "src/sum.ts", id = file + "#calculate"
const fixture = () => tree({ [file]: lines.join("\r\n") + "\r\n" })

test("function selects just the requested fields and keeps the original default", () => {
  const read = client(fixture())
  const full = read({ id, code: true })
  expect(full.code).toBe(lines.slice(2, 5).join("\n"))
  expect(full.summary).toMatchObject({ calls: 1, callers: 1 })
  expect(full.calls[0].id).toBe(file + "#helper")
  expect(read({ id, fields: ["code"] })).toEqual({ v: full.v, id, fromLine: 3, code: full.code, truncated: false })
  expect(read({ id, fields: ["callers", "signature"] })).toEqual({ v: full.v, id, callers: full.callers, signature: full.signature })
  expect(read({ id, code: true, fields: ["summary"] })).toEqual({
    v: full.v, id, code: full.code, fromLine: 3, truncated: false, summary: full.summary,
  })
  expect(read({ id }).code).toBeUndefined()
  for (const fields of [[], ["typo"], ["code", "code"]]) expect(read({ id, fields }, true).error).toMatch(/fields/)
  expect(read({ id, code: false, fields: ["code"] }, true).error).toMatch(/code/)
})

test("continuation lines omit repeated links but an explicit field selection can restore them", () => {
  const read = client(fixture())
  const first = read({ id, code: true, max_lines: 1 })
  expect(first.calls).toHaveLength(1)
  const next = read({ id, code: true, from_line: first.nextLine })
  expect(next).toEqual({ v: first.v, id, fromLine: 4, code: lines.slice(3, 5).join("\n"), truncated: false })
  const explicit = read({ id, from_line: 4, fields: ["calls", "code"] })
  expect(explicit).toEqual({ ...next, calls: first.calls })
})

test("indexed files accept inclusive absolute ranges across declarations, blank lines and optional numbering", () => {
  const read = client(fixture())
  const first = read({ file, from_line: 1, to_line: 6, max_lines: 3 })
  expect(first).toEqual({ v: expect.any(String), rebuilt: true, id: file + "#<module>", file,
    code: lines.slice(0, 3).join("\n"), fromLine: 1, nextLine: 4, truncated: true })
  const end = read({ file: ".\\src\\sum.ts", from_line: first.nextLine, to_line: 6, numbered: true })
  expect(end.code).toBe("4: " + lines[3] + "\n5: }\n6: " + lines[5])
  expect(end.truncated).toBe(false)
  expect(end.nextLine).toBeUndefined()
  expect(read({ file, from_line: 7, to_line: 90 }).code).toBe(lines[6])
  expect(read({ id, fields: ["code"], from_line: 4, to_line: 4, numbered: true }).code).toBe("4: " + lines[3])
  expect(read({ id, fields: ["code"], from_line: 2 }, true).error).toMatch(/from_line.*file/)
  expect(read({ file, from_line: 8 }, true).error).toMatch(/from_line/)
  expect(read({ file, from_line: 4, to_line: 3 }, true).error).toMatch(/to_line/)
  expect(read({ id, file }, true).error).toMatch(/id.*file/)
  expect(read({}, true).error).toMatch(/id.*file/)
  expect(read({ id, to_line: 4 }, true).error).toMatch(/code/)
  expect(read({ file, fields: ["calls"] }, true).error).toMatch(/fields/)
  expect(read({ file, code: false }, true).error).toMatch(/code/)
})

test("file requests can reach only the current indexed sources", () => {
  const root = tree({ "ok.ts": "export const a = 3", "skip.ts": "ignored", ".gitignore": "skip.ts",
    "note.txt": "hidden", "vendor.d.ts": "declare const hidden: number", "bundle.min.js": "hidden", "empty.ts": "" })
  const read = client(root)
  expect(read({ file: "empty.ts" })).toMatchObject({ code: "", fromLine: 1, truncated: false })
  for (const path of ["other.ts", "skip.ts", "note.txt", "vendor.d.ts", "bundle.min.js", "../hidden.ts", "x/../ok.ts",
    "ok.ts#<module>", join(root, "ok.ts")]) {
    const result = read({ file: path }, true)
    expect(result.error).toMatch(/indexed/i)
    expect(result.code).toBeUndefined()
  }
  renameSync(join(root, "ok.ts"), join(root, "new.ts"))
  expect(read({ file: "ok.ts" }, true).error).toMatch(/indexed/i)
  expect(read({ file: "new.ts" }).code).toBe("export const a = 3")
})

test("compact replies keep duplicate and reuse notices, including the current source", () => {
  const a = "  static load() { return 1 }", b = "  load() { return 2 }"
  const root = tree({ "a.ts": "class Data {\n" + a + "\n" + b + "\n}" })
  const read = client(root)
  const args = { id: "a.ts#Data.load", fields: ["code"] }
  expect(read(args).sameName).toHaveLength(2)
  writeFileSync(join(root, "a.ts"), "class Data {\n" + b + "\n" + a + "\n}")
  expect(read(args)).toMatchObject({ rebuilt: true, reused: args.id + "~2", code: b })
  expect(read(args).reused).toBeUndefined()
  renameSync(join(root, "a.ts"), join(root, "moved.ts"))
  expect(read(args)).toMatchObject({ id: "moved.ts#Data.load", movedFrom: args.id, code: b })
})

test("compact range reads log just the delivered node and no source", () => {
  vi.stubEnv("CODEGRAPH_HOME", tree({}))
  const root = fixture()
  const read = client(root, true)
  read({ id, fields: ["code"] })
  read({ file, from_line: 4, to_line: 4 })
  const { entries } = readActivity(root)
  expect(entries.map(e => e.ids)).toEqual([[id], [file + "#<module>"]])
  expect(readFileSync(activityFile(root), "utf8")).not.toContain("return helper")
})

test("file, node and literal search share the compiler's decoding and line breaks", () => {
  const root = tree({})
  writeFileSync(join(root, "data.ts"), Buffer.from("\ufeff// header\rfunction show() {\u2028  return '💡'\r\n}\n", "utf16le"))
  const read = client(root)
  const snippet = read({ file: "data.ts", from_line: 2, to_line: 4 })
  expect(snippet.code).toBe("function show() {\n  return '💡'\n}")
  expect(read({ id: "data.ts#show", fields: ["code"] }).code).toBe(snippet.code)
  const result = new ProjectTools({ root }).prepare("find", { mode: "text", query: "💡" })
  expect(JSON.parse(result.text).results[0]).toMatchObject({ line: 3, text: "  return '💡'" })
})

test("line numbers and JSON escaping count towards the byte budget", () => {
  const content = Array.from({ length: 80 }, () => "// " + '🌱\\"'.repeat(20))
  const read = client(tree({ "lines.ts": content.join("\n") }))
  const received: string[] = []
  let from_line = 1
  for (;;) {
    const result = read({ file: "lines.ts", max_bytes: 2000, from_line, numbered: true })
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2000)
    received.push(...result.code.split("\n"))
    if (!result.truncated) break
    expect(result.nextLine).toBeGreaterThan(from_line)
    from_line = result.nextLine
  }
  expect(received).toEqual(content.map((line, i) => (i + 1) + ": " + line))
  const long = "// " + "x".repeat(1700)
  const single = client(tree({ "large.ts": long }))
  expect(single({ file: "large.ts", max_bytes: 2000 }).code).toBe(long)
})

test("a change between the version check and reading source cannot return old code", () => {
  const root = fixture()
  const live = new LiveIndex({ root })
  const version = live.read()
  vi.spyOn(live, "read").mockReturnValue(version)
  writeFileSync(join(root, file), "// different content")
  const tools = new ProjectTools({ root }, live)
  for (const result of [
    tools.prepare("find", { query: "HEADER", mode: "text" }),
    tools.prepare("function", { file, from_line: 1 }),
    tools.prepare("function", { id, fields: ["code"] }),
  ]) {
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.text).error).toMatch(/source changed/i)
    expect(result.text).not.toMatch(/different content|HEADER/)
  }
})
