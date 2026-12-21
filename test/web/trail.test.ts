import { expect, test } from "vitest"
import { pairNodes } from "../../src/core/changes/pair.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { carryOver, initialState, reduce } from "../../web/src/state.js"
import { buildWalk, foldsOf, nextLine, visibleSteps } from "../../web/src/trail/model.js"
import { makeGraph } from "../core/helpers/graph.js"

const main = "api.js#handler", log = "log.js#log", print = "log.js#print", save = "db.js#save"
const route = "route:GET /"
const graph = makeGraph({
  nodes: [main, log, print, save],
  edges: [[main, log], [log, print], [main, save]],
  node: {
    [save]: { externalCalls: [{ module: "pg", name: "pool.query", count: 1, lines: [23] }] },
    [print]: { externalCalls: [{ module: "<global>", name: "console.log", count: 1, lines: [42] }] },
  },
  entryPoints: [{ id: route, kind: "route", nodes: [main] }],
})
graph.edges.forEach((edge, i) => { edge.lines = [10 + i] })
const index = buildIndex(graph)
const selected = reduce(initialState, { type: "showTrail", targets: [main], entryPoint: route })

test("nested auxiliary calls share one fold, and visible steps always keep their original numbers", () => {
  const walk = buildWalk(index, selected)
  const { owner, groups } = foldsOf(walk)
  expect([...groups]).toEqual([[1, { first: 2, count: 2, secondary: true }]])
  expect([...owner]).toEqual([[2, 1], [3, 1]])
  expect(visibleSteps(walk, owner, new Set())).toEqual([1, 4])
  expect(visibleSteps(walk, owner, new Set([1]))).toEqual([1, 2, 3, 4])
})

test("the highlighted call follows the chosen branch, down to the result itself", () => {
  const walk = buildWalk(index, selected)
  const [debug, write] = walk.results
  expect(nextLine(walk, 1, [1, 4])).toBe(12)
  expect(nextLine(walk, 1, [1, 2, 3, 4], debug)).toBe(10)
  expect(nextLine(walk, 1, [1, 2, 3, 4], write)).toBe(12)
  expect(nextLine(walk, 4, [1, 4], write)).toBe(23)
  expect(nextLine(walk, 3, [1, 2, 3, 4], debug)).toBe(42)
  const path = buildWalk(index, { ...selected, pathTo: [print] })
  expect(nextLine(path, 1, [1, 2, 3])).toBe(10)
  expect(nextLine(path, 2, [1, 2, 3])).toBe(11)
  expect(nextLine(path, 3, [1, 2, 3])).toBeUndefined()
})

test("an entry whose id now belongs to another handler cannot silently replace an open trail or beam", () => {
  const other = structuredClone(graph)
  other.entryPoints[0].nodes = [save]
  for (const state of [selected, reduce(initialState, { type: "showBeam", targets: [main], entryPoint: route })]) {
    const carried = carryOver(state, pairNodes(graph, other), buildIndex(other))
    expect(carried.lost).toBe(1)
    expect(carried.state).toMatchObject({ view: "overview", selection: [] })
  }
})

test("a path keeps both ends on refresh and leaves the trail if the destination disappears", () => {
  const path = { ...selected, pathTo: [save] }
  const same = carryOver(path, pairNodes(graph, graph), index)
  expect(same.state).toMatchObject({ view: "trail", selection: [main], pathTo: [save], entryPoint: route })
  const after = structuredClone(graph)
  after.nodes.pop()
  after.edges.pop()
  const gone = carryOver(path, pairNodes(graph, after), buildIndex(after))
  expect(gone.state.view).toBe("overview")
  expect(gone.lost).toBe(1)
})

test("entry middleware with no results can be revealed even when it precedes the first visible step", () => {
  const walk = buildWalk(index, { ...selected, selection: [log, save] })
  const { groups, owner } = foldsOf(walk)
  expect(groups.get(0)).toMatchObject({ count: 2, first: 1 })
  expect(visibleSteps(walk, owner, new Set())).toEqual([3])
  expect(visibleSteps(walk, owner, new Set([0]))).toEqual([1, 2, 3])
})
