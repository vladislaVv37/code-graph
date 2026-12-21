import { expect, test } from "vitest"
import { blastRadius, blastReport, blastSummary } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import type { BlastNode } from "../../src/core/model.js"
import { G1, makeGraph } from "./helpers/graph.js"

const ix = buildIndex(G1)
const ids = (list: BlastNode[]) => list.map((n) => `${n.id}@${n.distance}${n.viaUnsure ? "?" : ""}`)

test("upstream and downstream are transitive, sorted by distance then id", () => {
  const r = blastRadius(ix, ["b.js#parse"])
  expect(ids(r.upstream)).toEqual(["b.js#load@1", "d.js#maybe@1?", "t.test.js#<module>@1",
                                   "a.js#main@2", "d.js#lonely@2?", "a.js#<module>@3"])
  expect(ids(r.downstream)).toEqual(["c.js#util@1", "c.js#deep@2"])
  expect(r.edges).toHaveLength(9)
})

test("summary and entry points", () => {
  const r = blastRadius(ix, ["b.js#parse"])
  expect(r.summary).toEqual({ entryPoints: 2, functions: 5, tests: 1, uses: 2,
                              unsureEntryPoints: 1, unsureFunctions: 2, notCounted: 2 })
  expect(r.entryPoints).toEqual([{ id: "script:a.js", viaUnsure: false }, { id: "script:d.js", viaUnsure: true }])
})

test("includeUnsure false drops unsure paths", () => {
  const r = blastRadius(ix, ["b.js#parse"], { includeUnsure: false })
  expect(ids(r.upstream)).toEqual(["b.js#load@1", "t.test.js#<module>@1", "a.js#main@2", "a.js#<module>@3"])
  expect(r.summary).toMatchObject({ entryPoints: 1, functions: 3, tests: 1, unsureFunctions: 0, unsureEntryPoints: 0 })
  expect(r.edges).toHaveLength(7)
})

test("several targets are excluded from both sides", () => {
  const r = blastRadius(ix, ["b.js#load", "b.js#parse"])
  expect(ids(r.upstream)).toEqual(["a.js#main@1", "d.js#maybe@1?", "t.test.js#<module>@1",
                                   "a.js#<module>@2", "d.js#lonely@2?"])
})

test("a cycle does not hang; a node may be both caller and callee", () => {
  const r = blastRadius(ix, ["c.js#util"])
  expect(r.upstream.map((n) => n.id)).toContain("c.js#deep")
  expect(r.downstream.map((n) => n.id)).toEqual(["c.js#deep"])
})

test("unknown target throws", () => expect(() => blastRadius(ix, ["nope"])).toThrow("Unknown node: nope"))

test("report carries nodes, entry points and unresolved entries", () => {
  const rep = blastReport(ix, blastRadius(ix, ["b.js#parse"]))
  expect(rep.nodes).toHaveLength(9)
  expect(rep.entryPoints.map((e) => e.id)).toEqual(["script:a.js", "script:d.js"])
  expect(rep.unresolved).toHaveLength(1)
})

test("the summary alone counts cycles, tests, unresolved sites and duplicate targets exactly once", () => {
  for (const targets of [[], ["b.js#parse"], ["c.js#util", "c.js#util"], ["b.js#load", "b.js#parse"]]) {
    for (const includeUnsure of [true, false]) {
      expect(blastSummary(ix, targets, { includeUnsure })).toEqual(blastRadius(ix, targets, { includeUnsure }).summary)
    }
  }
  expect(() => blastSummary(ix, ["nope"])).toThrow("Unknown node: nope")
})

test("a longer sure path still counts and an entry on two paths has one certainty", () => {
  const a = "a#A", b = "a#B", c = "a#C", d = "a#D"
  const index = buildIndex(makeGraph({
    nodes: [a, b, c, d],
    edges: [[a, c, "call", "unsure"], [a, b], [b, c], [d, c, "call", "unsure"], [c, a]],
    entryPoints: [{ id: "script:first", kind: "script", nodes: [a, d] }, { id: "script:second", kind: "script", nodes: [d] }],
  }))
  expect(blastSummary(index, [c])).toEqual({ entryPoints: 2, functions: 3, tests: 0, uses: 2,
    unsureEntryPoints: 1, unsureFunctions: 1, notCounted: 0 })
  expect(blastRadius(index, [c]).upstream).toContainEqual({ id: a, distance: 1, viaUnsure: false })
  expect(blastSummary(index, [c], { includeUnsure: false })).toMatchObject({ entryPoints: 1, functions: 2, uses: 2, unsureFunctions: 0 })
})

test("10 000 nodes are traversed in under 300 ms", () => {
  // nodes f.js#n0 ... f.js#n9999, edges n(i) -> n(i+1) and n(i) -> n(i+2)
  const bigNodes = Array.from({ length: 10000 }, (_, i) => `f.js#n${i}`)
  const bigEdges: [string, string][] = []
  for (let i = 0; i < 10000; i++) {
    if (i + 1 < 10000) bigEdges.push([`f.js#n${i}`, `f.js#n${i + 1}`])
    if (i + 2 < 10000) bigEdges.push([`f.js#n${i}`, `f.js#n${i + 2}`])
  }
  const big = buildIndex(makeGraph({ nodes: bigNodes, edges: bigEdges }))
  // the best of three runs: one slow run on a busy machine says nothing about the walk
  const times = [0, 1, 2].map(() => {
    const t = performance.now()
    blastRadius(big, ["f.js#n5000"])
    return performance.now() - t
  })
  expect(Math.min(...times)).toBeLessThan(300)
})
