import { expect, test } from "vitest"
import type { BaseInfo } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { callersOfRemoved, noLinesReason, noLinesText, whatChanged } from "../../web/src/changes/whatChanged.js"
import { makeReport } from "../core/helpers/graph.js"
import { changedFixture } from "./helpers.js"

const { now, index, edge, report } = changedFixture()

test("what changed in a function: its signature, its lines and the calls it gained and lost", () => {
  expect(whatChanged(report, index, "svc.js#listUsers")).toEqual({
    status: "changed", bodyOnly: false,
    signature: { before: "listUsers(page)", after: "listUsers(page, size)" },
    lines: { before: [40, 51], after: [40, 54] },
    calls: {
      added: [{ id: "svc.js#findPaged", name: "findPaged", file: "svc.js", gone: false }],
      removed: [{ id: "db.js#findAll", name: "findAll", file: "db.js", gone: false }, { id: "sort.js#byName", name: "byName", file: "sort.js", gone: true }],
    },
  })
  expect(whatChanged(report, index, "db.js#findAll")).toMatchObject({ status: "changed", bodyOnly: true, calls: { added: [], removed: [] } })
  expect([whatChanged(report, index, "svc.js#findPaged"), whatChanged(report, index, "ui.js#show")]).toEqual([null, null])
  expect(callersOfRemoved(report, index, "svc.js#legacyList")).toEqual([{ id: "ui.js#show", name: "show", file: "ui.js", gone: false }])
})

test("only a commit has the earlier code", () => {
  const snapshot: BaseInfo = { kind: "snapshot", id: "1-x", name: "x", savedAt: "" }
  expect([noLinesReason(report.base!), noLinesReason(snapshot), noLinesReason({ kind: "session", startedAt: "" })]).toEqual([null, "snapshot", "session"])
  expect(noLinesText("snapshot", false, m)).toBe("Line-by-line comparison needs a git commit. This base is a snapshot: it keeps the graph, not the code.")
  expect(noLinesText("snapshot", true, m)).toBe("Line-by-line comparison needs a git commit. This base is a snapshot: it keeps the graph, not the code. Pick a commit next to the Changes button to compare the lines.")
  expect(noLinesText("too-long", true, m)).toBe("This function is longer than 1,500 lines in one of the two states, so its lines are not compared.")
  expect(noLinesText("failed", true, m, "no such object")).toBe("The earlier code could not be read: no such object")
})

test("a removed caller and its namesake in the new graph have different calls", () => {
  const id = "svc.js#listUsers"
  const mixed = makeReport(now, {
    nodes: [
      { status: "removed", id, node: { kind: "function", name: "earlier", file: "svc.js", startLine: 1, endLine: 1, signature: "earlier()" } },
      { status: "rewired", id },
    ],
    edges: { added: [edge(id, "svc.js#findPaged", { kind: "ref" })], removed: [
      edge(id, "svc.js#legacyList", { fromGone: true, toGone: true }),
      edge(id, "db.js#findAll"),
      edge("ui.js#show", id),
      edge(id, id, { fromGone: true, toGone: true }),
    ] },
  })
  expect(whatChanged(mixed, index, id)?.calls).toEqual({
    added: [{ id: "svc.js#findPaged", name: "findPaged", file: "svc.js", gone: false }],
    removed: [{ id: "db.js#findAll", name: "findAll", file: "db.js", gone: false }],
  })
  expect(callersOfRemoved(mixed, index, id)).toEqual([{ id, name: "earlier", file: "svc.js", gone: true }])
})

test("a move and a changed description use the earlier identity, and line counts agree in number", () => {
  const changed = makeReport(now, { nodes: [
    { status: "moved", id: "svc.js#listUsers", before: "v1.js#listUsers" },
    { ...report.nodes[1], node: { ...report.nodes[1].node!, doc: "Finds all rows." } },
  ] })
  expect(whatChanged(changed, index, "svc.js#listUsers")).toMatchObject({ status: "moved", movedFrom: "v1.js" })
  expect(whatChanged(changed, index, "db.js#findAll")).toMatchObject({ doc: { before: "Finds all rows.", after: undefined }, bodyOnly: false })
  expect(m.ui.linesWere(40, 40, 21, 22)).toBe("was line 40 (1 line), now lines 21–22 (2 lines)")
})
