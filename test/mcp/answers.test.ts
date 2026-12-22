import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import type { GraphEdge } from "../../src/core/model.js"
import { messages } from "../../src/i18n/index.js"
import { changesAnswer, functionAnswer, overview, radiusAnswer, trailAnswer } from "../../src/mcp/answers.js"
import { DEFAULT_BYTES, MAX_BYTES, MIN_BYTES, type Fields } from "../../src/mcp/page.js"
import { G1, makeGraph, makeReport } from "../core/helpers/graph.js"

const header = { v: "current" }
const limits = [MIN_BYTES, DEFAULT_BYTES, MAX_BYTES]
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const parse = (value: unknown) => JSON.parse(JSON.stringify(value))

test.each(limits)("one edge with 10,000 lines, 100,000 character descriptions and 10,000 unresolved sites stay small at %i bytes", max_bytes => {
  const target = "math.ts#sum", caller = "cart.ts#order"
  const huge = "λ😀".repeat(50_000)
  const lines = Array.from({ length: 10_000 }, (_, i) => i + 1)
  const graph = makeGraph({
    nodes: [target, caller], edges: [[caller, target]],
    node: { [caller]: { signature: huge, doc: huge }, [target]: { doc: huge } },
    unresolved: [{ name: "sum", candidates: [target], reason: "builtin-name", sites: lines.map(line => ({ from: caller, line })) }],
  })
  graph.edges[0].lines = lines
  const index = buildIndex(graph)
  const result = parse(radiusAnswer(index, [target], { target, max_bytes }, header))
  expect(result.summary.notCounted).toBe(10_000)
  expect(result.callers[0].sites).toBe(10_000)
  expect(result.callers[0].locations.map((s: any) => s.line)).toEqual([1, 2, 3, 4, 5])
  expect(result.callers[0].signature.length).toBeLessThanOrEqual(200)
  expect(bytes(result)).toBeLessThanOrEqual(max_bytes)
  const fn = parse(functionAnswer(index, target, { id: target }, header))
  expect(fn.doc.length).toBeLessThanOrEqual(200)
  expect(fn.callers[0]).toMatchObject({ sites: 10_000, lines: [1, 2, 3, 4, 5] })
})

test("UTF-8 pages cover every target, entry, test and caller once with stable counts and no duplicate offset", () => {
  const target = "цена.ts#цена"
  const nodes = Array.from({ length: 180 }, (_, i) => `папка/товар${i}.ts#сумма${i}`)
  const graph = makeGraph({
    nodes: [target, ...nodes], edges: nodes.map(n => [n, target]),
    entryPoints: nodes.slice(0, 20).map((n, i) => ({ kind: "custom", id: `custom:📦${i}`, nodes: [n] })),
  })
  graph.files[3].isTest = true
  const index = buildIndex(graph)
  const answer = (max_bytes: number, cursor?: string) => parse(radiusAnswer(index, [target], { target, max_bytes, cursor }, header))
  const first = answer(2_000)
  expect(first.nextCursor).toBeTruthy()
  expect(first.summary).toEqual(answer(48_000).summary)
  const keys = ["targets", "entryPoints", "callers", "tests"]
  const seen = new Map(keys.map(k => [k, [] as string[]]))
  const totals = [1, 20, 179, 1]
  let cursor: string | undefined, pages = 0
  do {
    const part = answer(2_000, cursor)
    expect(bytes(part)).toBeLessThanOrEqual(2_000)
    expect(part.summary).toEqual(first.summary)
    expect(keys.some(k => part[k].length)).toBe(true)
    for (const [i, key] of keys.entries()) {
      const list = seen.get(key)!
      list.push(...part[key].map((x: any) => x.id ?? x))
      expect(list.length + (part.remaining?.[key] ?? 0)).toBe(totals[i])
    }
    cursor = part.nextCursor
    expect(++pages).toBeLessThan(220)
  } while (cursor)
  for (const [i, key] of keys.entries()) expect(new Set(seen.get(key)).size).toBe(totals[i])
  expect([...seen.get("callers")!, ...seen.get("tests")!].sort()).toEqual(nodes.sort())
  expect(() => answer(2_000, first.nextCursor + "!")).toThrow(/cursor/)
  expect(() => answer(3_000, first.nextCursor)).toThrow(/cursor/)
  expect(() => overview(index, { cursor: first.nextCursor, max_bytes: 2_000 }, header)).toThrow(/cursor/)
})

test("a single oversized item makes progress and the following page starts at the next item", () => {
  const huge = "x".repeat(2200) + ".ts#name"
  const id = "a.js#sum"
  const index = buildIndex(makeGraph({ nodes: [huge, id], edges: [] }))
  const args = { target: [huge, id], max_bytes: 2_000 }
  const first = radiusAnswer(index, args.target, args, header)
  expect(first.targets).toEqual([huge])
  expect(bytes(first) - bytes(huge)).toBeLessThan(2_000)
  expect(radiusAnswer(index, args.target, { ...args, cursor: String(first.nextCursor) }, header).targets).toEqual([id])
})

test("one combined radius counts order once and includes direct evidence for each target", () => {
  const a = "a.ts#discount", b = "b.ts#tax", caller = "c.ts#order"
  const index = buildIndex(makeGraph({ nodes: [a, b, caller], edges: [[caller, a], [caller, b, "ref", "unsure"]] }))
  const result = parse(radiusAnswer(index, [a, b, a], { target: [a, b, a] }, header))
  expect(result.summary.functions).toBe(1)
  expect(result.targets).toEqual([a, b])
  expect(result.callers[0].locations.map((l: any) => l.to)).toEqual([a, b])
  expect(parse(radiusAnswer(index, [b], { target: b, include_unsure: false }, header)).summary.functions).toBe(0)
})

test("a hint appears only on the first page of a radius with no detected entry points", () => {
  const target = "base.ts#Base.run"
  const callers = Array.from({ length: 30 }, (_, i) => `lib.ts#use${i}`)
  const args = { target, max_bytes: MIN_BYTES }
  const index = buildIndex(makeGraph({ nodes: [target, ...callers], edges: callers.map(n => [n, target]) }))
  const first = parse(radiusAnswer(index, [target], args, header))
  expect(first.summary.entryPoints).toBe(0)
  expect(first.hint).toMatch(/interface calls.*callbacks.*find.*text/)
  expect(first.nextCursor).toBeTruthy()
  const second = parse(radiusAnswer(index, [target], { ...args, cursor: first.nextCursor }, header))
  expect(second.hint).toBeUndefined()
})

test("a trail page retains original step numbers, a path reports no route, and external calls have counts", () => {
  const index = buildIndex(G1)
  const start = { nodes: ["a.js#main"] }
  const args = { from: "main", all: true, depth: 1 }
  const result = parse(trailAnswer(index, start, undefined, args, header))
  expect(result.steps.map((s: any) => s.step)).toEqual([1, 2])
  expect(result.note).toBe(messages.trail.note)
  expect(trailAnswer(index, start, ["d.js#lonely"], { from: "main", to: "lonely" }, header)).toMatchObject({ found: false })
  const id = "fs.js#run"
  const calls = Array.from({ length: 55 }, (_, i) => ({ name: String(i), module: "fs", count: 6, lines: [1, 2, 3, 4, 5, 6] }))
  const graph = makeGraph({ nodes: [id], node: { [id]: { externalCalls: calls } }, edges: [] })
  const fn = parse(functionAnswer(buildIndex(graph), id, { id }, header))
  expect(fn.externalCalls).toHaveLength(30)
  expect(fn.summary.externalCalls).toBe(55)
  expect(fn.externalCalls[0]).toMatchObject({ count: 6, lines: [1, 2, 3, 4, 5] })
})

test("changes put new findings first, bind the base to the cursor and bound long edge lists", () => {
  const edge: GraphEdge = { ...G1.edges[0], lines: Array.from({ length: 10_000 }, (_, i) => i + 1) }
  const report = makeReport(G1, {
    findings: [{ kind: "unimported-file", state: "old", file: "old.ts" }, { kind: "unimported-file", state: "new", file: "new.ts" }],
    edges: { added: Array(300).fill(edge), removed: [] },
  })
  const first: Fields = changesAnswer(report, { max_bytes: 2_000 }, header)
  expect(bytes(first)).toBeLessThanOrEqual(2_000)
  expect(parse(first).findings.map((f: any) => f.state)).toEqual(["new", "old"])
  expect(parse(first).addedLinks[0]).toMatchObject({ sites: 10_000, lines: [1, 2, 3, 4, 5] })
  expect(first.nextCursor).toBeTruthy()
  const other = { ...report, base: { kind: "session" as const, startedAt: "2026-01-01T00:00:00Z" } }
  expect(() => changesAnswer(other, { max_bytes: 2_000, cursor: String(first.nextCursor) }, header)).toThrow(/cursor/)
})
