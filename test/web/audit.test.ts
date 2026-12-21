import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { healthWarnings, pathCaption } from "../../web/src/details.js"
import { edgeLabels } from "../../web/src/layout.js"
import { buildCanvas, initialState, reduce, type CanvasModel } from "../../web/src/state.js"
import { makeGraph, type GraphSpec } from "../core/helpers/graph.js"

test("a syntax error alone or an excluded profile alone turns off the clear badge", () => {
  const { stats } = makeGraph({ nodes: [], edges: [] })
  expect(healthWarnings({ ...stats, syntaxErrors: [{ file: "bad.js", line: 1, column: 2, code: 1109, message: "bad" }] })).toBe(1)
  expect(healthWarnings({ ...stats, profileFolders: ["Edge/User Data"] })).toBe(1)
  expect(healthWarnings({ ...stats, unmatchedIgnore: ["oops"] })).toBe(1)
})

test("a shortened heading keeps the last folders and extension where possible", () => {
  expect(pathCaption("src/index.js", 12)).toBe("src/index.js")
  const path = "packages/vite/src/node/__tests__/shared/resolve.spec.ts"
  expect(pathCaption(path, 28)).toMatch(/….*shared\/resolve\.spec\.ts$/)
  for (let n = 6; n < path.length; n++) {
    expect(pathCaption(path, n).length).toBeLessThanOrEqual(n)
    expect(pathCaption(path, n)).toMatch(/\.ts$/)
  }
})

test("labels on adjacent routes are separated and avoid the title of an enclosing frame", () => {
  const model: CanvasModel = {
    nodes: [{ type: "file", id: "f", label: "src/a.js", functions: 2, isTest: false, affected: 0, expanded: true, entryPoints: 0, dim: false }],
    edges: [121, 104, 24].map((count, i) => ({ id: "e" + i, count, source: "a", target: "b", dim: false, unsure: false })),
    totalNodes: 1, radius: null,
  }
  const layout = {
    boxes: { f: { x: 30, y: 100, width: 100, height: 100 } },
    routes: Object.fromEntries(model.edges.map((e, i) => [e.id, [{ x: 54 + i * 4, y: 0 }, { x: 54 + i * 4, y: 224 }]])),
  }
  const placed = edgeLabels(model, layout)
  expect(placed.size).toBe(3)
  const positions = [...placed.values()].map(p => p.y).sort((a, b) => a - b)
  expect(positions.every(y => y <= 90 || y >= 140)).toBe(true)
  expect(Math.min(positions[1] - positions[0], positions[2] - positions[1])).toBeGreaterThanOrEqual(18)
})

test("a page of sure callers can be compacted on demand, retaining each visible sure link", () => {
  const target = "lib.js#send"
  const callers = Array.from({ length: 50 }, (_, i) => "f" + i + ".js#use")
  const index = buildIndex(makeGraph({ nodes: [target, ...callers], edges: callers.map(id => [id, target, "call"]) }))
  const state = reduce(initialState, { type: "showBeam", targets: [target] })
  const full = buildCanvas(index, state)
  expect(full.compact).toBe(false)
  const compact = buildCanvas(index, reduce(state, { type: "setCompact", value: true }))
  expect(compact.nodes.filter(n => n.type === "function")).toHaveLength(12)
  expect(compact.edges.reduce((sum, e) => sum + e.count, 0)).toBe(50)
  expect(compact.radius).toEqual(full.radius)
})

test("compact beams limit uncertain fan-in, keep real links and restore the full page on demand", () => {
  const targets = ["lib.js#send", "lib.js#other"]
  const callers = Array.from({ length: 24 }, (_, i) => "f" + i + ".js#caller")
  const edges: GraphSpec["edges"] = [[targets[0], targets[1]]]
  for (const from of callers) for (const to of targets) edges.push([from, to, "call", "unsure"])
  const index = buildIndex(makeGraph({ nodes: [...targets, ...callers], edges }))
  const state = reduce(initialState, { type: "showBeam", targets: [targets[0]] })
  const compact = buildCanvas(index, state)
  expect(compact.compact).toBe(true)
  expect(compact.edges.filter(e => e.unsure).length).toBeLessThan(20)
  expect(compact.edges.some(e => !e.unsure && e.target === targets[1])).toBe(true)
  expect(compact.nodes.some(n => n.type === "more" && n.direction === "up")).toBe(true)
  const full = buildCanvas(index, reduce(state, { type: "setCompact", value: false }))
  expect(full.compact).toBe(false)
  expect(full.edges).toHaveLength(49)
  expect(full.radius).toEqual(compact.radius)
  const more = buildCanvas(index, reduce(state, { type: "more", direction: "up" }))
  expect(more.nodes.filter(n => n.type === "function")).toHaveLength(26)
  const sure = buildCanvas(index, reduce(state, { type: "setIncludeUnsure", value: false }))
  expect(sure.edges).toHaveLength(1)
  expect(sure.compact).toBeUndefined()
})
