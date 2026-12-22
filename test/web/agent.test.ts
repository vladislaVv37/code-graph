import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import type { ActivityEntry } from "../../src/core/model.js"
import { argumentOf } from "../../web/src/agent/model.js"
import { buildCanvas, initialState, reduce } from "../../web/src/state.js"
import { makeGraph } from "../core/helpers/graph.js"

test("the agent panel labels grouped lookups and reads without needing source text", () => {
  const label = (args: ActivityEntry["args"]) => argumentOf({ args } as ActivityEntry)
  expect(label({ queries: ["run", "show"] })).toBe("run, show")
  expect(label({ reads: ["a.ts", "b.ts#run"] })).toBe("a.ts, b.ts#run")
  expect(label({ mode: "text", path: "src/views" })).toBe("src/views")
})

test("the slice is paged by 40, prioritizes recorded targets and never adds a target not in the reply", () => {
  const ids = Array.from({ length: 81 }, (_, i) => `lib.js#f${i}`)
  const targets = [ids[80], "not-in-answer.js#helper"]
  const graph = makeGraph({ nodes: [...ids, targets[1], "unit.js#test"], files: { "unit.js": { isTest: true } },
    edges: [[ids[80], ids[0]], [ids[1], ids[0], "call", "unsure"], [targets[1], ids[0]]] })
  const entry: ActivityEntry = { id: "1", at: "2026-01-01T00:00:00Z", tool: "blast_radius", ms: 7, args: { include_unsure: false },
    targets, v: "older", ids: [...ids, "missing", "unit.js#test"], idsTotal: 83, files: 3, bytes: 600, sourceBytes: 800 }
  const index = buildIndex(graph)
  const show = (page = 0) => buildCanvas(index, reduce({ ...initialState, hideTests: true }, { type: "showActivity", entry, page }))
  const first = show()
  expect(first.slice).toMatchObject({ pages: 3, page: 0, missing: 1, hidden: 1 })
  expect(first.nodes.filter(n => n.type === "function")).toHaveLength(40)
  expect(first.nodes.filter(n => n.type === "function" && n.isTarget).map(n => n.id)).toEqual([targets[0]])
  expect(first.edges).toMatchObject([{ source: targets[0], target: ids[0] }])
  expect(show(2).slice!.ids).toHaveLength(1)
  expect([0, 1, 2].flatMap(p => show(p).slice!.ids).sort()).toEqual(ids.slice().sort())
  expect(show(999).slice!.page).toBe(2)
})
