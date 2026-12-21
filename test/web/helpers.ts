import { buildIndex } from "../../src/core/graph/index.js"
import type { FileImport, Graph, RemovedEdge } from "../../src/core/model.js"
import { noChanges, reduceScreen, type Request, type ScreenState } from "../../web/src/screen.js"
import { initialFolders, initialState } from "../../web/src/state.js"
import { makeGraph, makeReport } from "../core/helpers/graph.js"

export const g = makeGraph({
  nodes: ["a.js#f", "a.js#g", "b.js#h", "c.js#k", "d.js#old", "t.test.js#t"],
  edges: [["a.js#f", "b.js#h"], ["b.js#h", "c.js#k"], ["t.test.js#t", "a.js#f"]],
  files: { "t.test.js": { isTest: true } },
  entryPoints: [{ id: "route:GET /users", kind: "route", nodes: ["a.js#f"] }],
})
export const link = (from: string, to: string): FileImport => ({ from, to, line: 1 })
export const report = makeReport(g, {
  nodes: [
    { status: "changed", id: "a.js#f" }, { status: "rewired", id: "a.js#g" }, { status: "added", id: "b.js#h" },
    { status: "moved", id: "c.js#k", before: "old.js#k" }, { status: "added", id: "t.test.js#t" }, { status: "removed", id: "x.js#gone" },
  ],
  edges: { added: [{ from: "a.js#f", to: "b.js#h", kind: "call", certainty: "sure", lines: [1] }], removed: [] },
  findings: [
    { kind: "cycle", state: "new", files: ["c.js", "d.js"], links: [link("c.js", "d.js"), link("d.js", "c.js")], newLinks: [link("d.js", "c.js")] },
    { kind: "no-callers", state: "new", node: "a.js#g", certainty: "sure", reason: "local" },
    { kind: "no-callers", state: "old", node: "d.js#old", certainty: "unsure", reason: "exported" },
  ],
})
export const index = buildIndex(g)

// Two same-named methods with distinct hashes.
export const swap = (first: string, second: string) => makeGraph({
  nodes: ["a.ts#C.read", "a.ts#C.read~2"], edges: [],
  node: { "a.ts#C.read": { hash: first }, "a.ts#C.read~2": { hash: second } },
})

// Two handlers with one signature. After both are edited, only their order pairs them.
export const handlers = (a: string, b: string) => makeGraph({
  nodes: ["a.ts#h", "a.ts#h~2"], edges: [],
  node: { "a.ts#h": { hash: a, signature: "h(req, res)" }, "a.ts#h~2": { hash: b, signature: "h(req, res)" } },
})

/** A screen on buildIndex(graph), as the browser opens it, with some fields set. */
export const start = (graph: Graph, fields: Partial<ScreenState> = {}): ScreenState => {
  const index = buildIndex(graph)
  return {
    index, canvas: { ...initialState, expandedFolders: initialFolders(index) }, anchor: undefined, panel: undefined, removed: undefined,
    reveal: undefined, notice: undefined, changes: noChanges, ...fields,
  }
}

export const send = (screen: ScreenState, ...requests: Request[]) => requests.reduce(reduceScreen, screen)
export const bases = (auto: boolean): Request => ({ type: "bases", answer: { options: [], default: null, auto } })

/** The same comparison for the pure functions and for the panels that draw it. */
export function changedFixture() {
  const now = makeGraph({
    nodes: ["svc.js#listUsers", "svc.js#findPaged", "db.js#findAll", "ui.js#show"],
    edges: [["svc.js#listUsers", "svc.js#findPaged"], ["ui.js#show", "svc.js#listUsers"]],
    node: { "svc.js#listUsers": { signature: "listUsers(page, size)", startLine: 40, endLine: 54, doc: "Lists the users of one page." },
            "db.js#findAll": { startLine: 3, endLine: 5 } },
  })
  const index = buildIndex(now)
  const edge = (from: string, to: string, more: Partial<RemovedEdge> = {}): RemovedEdge => ({ from, to, kind: "call", certainty: "sure", lines: [1], ...more })
  const report = makeReport(now, {
    nodes: [
      { status: "changed", id: "svc.js#listUsers", node: { kind: "function", name: "listUsers", file: "svc.js", startLine: 40, endLine: 51, signature: "listUsers(page)", doc: "Lists the users of one page." } },
      { status: "changed", id: "db.js#findAll", node: { kind: "function", name: "findAll", file: "db.js", startLine: 3, endLine: 5, signature: "findAll()" } },
      { status: "added", id: "svc.js#findPaged" },
      { status: "removed", id: "svc.js#legacyList", node: { kind: "function", name: "legacyList", file: "svc.js", startLine: 60, endLine: 62, signature: "legacyList()" } },
    ],
    edges: {
      added: [edge("svc.js#listUsers", "svc.js#findPaged")],
      removed: [edge("svc.js#listUsers", "db.js#findAll"), edge("svc.js#listUsers", "sort.js#byName", { toGone: true }), edge("ui.js#show", "svc.js#legacyList", { toGone: true }),
        edge("svc.js#listUsers", "x.js#maybe", { certainty: "unsure", toGone: true })],
    },
  })
  return { now, index, edge, report }
}
