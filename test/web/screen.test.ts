import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import type { BaseInfo } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { comparisonDue, reduceScreen, shownReport } from "../../web/src/screen.js"
import { initialState } from "../../web/src/state.js"
import { makeGraph, makeReport } from "../core/helpers/graph.js"
import { bases, handlers, send, start, swap } from "./helpers.js"

test("after a refresh the open panel shows the same function under its new id", () => {
  const screen = start(swap("S", "I"), { panel: "a.ts#C.read" })
  const next = reduceScreen(screen, { type: "reindexed", index: buildIndex(swap("I", "S")) })
  expect(next.panel).toBe("a.ts#C.read~2")
  expect(next.notice).toBeUndefined()
})

test("a panel whose function cannot be told apart closes and the screen says so; the next action clears the line", () => {
  const screen = start(handlers("1", "2"), { panel: "a.ts#h" })
  const next = reduceScreen(screen, { type: "reindexed", index: buildIndex(handlers("3", "4")) })
  expect(next.panel).toBeUndefined()
  expect(next.notice).toBe(m.ui.selectionLost)
  expect(reduceScreen(next, { type: "act", action: { type: "clear" } }).notice).toBeUndefined()
})

test("a selected function that cannot be told apart is dropped and the screen says so", () => {
  const screen = start(handlers("1", "2"), { canvas: { ...initialState, selection: ["a.ts#h"] } })
  const next = reduceScreen(screen, { type: "reindexed", index: buildIndex(handlers("3", "4")) })
  expect(next.canvas.selection).toEqual([])
  expect(next.notice).toBe(m.ui.selectionLost)
})

test("a panel whose function is gone closes without a notice", () => {
  const screen = start(makeGraph({ nodes: ["a.ts#f", "a.ts#g"], edges: [] }), { panel: "a.ts#g" })
  const next = reduceScreen(screen, { type: "reindexed", index: buildIndex(makeGraph({ nodes: ["a.ts#f"], edges: [] })) })
  expect(next.panel).toBeUndefined()
  expect(next.notice).toBeUndefined()
})

const g = makeGraph({ nodes: ["a.js#f", "b.js#h"], edges: [["a.js#f", "b.js#h"]] })
const HEAD_ID = `git:${"a".repeat(40)}`

test("nothing is asked before the first picture, nor without the server's word or the person's", () => {
  expect(comparisonDue(send(start(g), bases(true)))).toBeNull()
  const ready = send(start(g), bases(true), { type: "pictured" })
  expect(comparisonDue(ready)).toEqual({ base: undefined })
  expect(comparisonDue(send(ready, { type: "comparing" }))).toBeNull()
  const manual = send(start(g), { type: "pictured" }, bases(false))
  expect(comparisonDue(manual)).toBeNull()
  const asked = send(manual, { type: "toggleChanges" })
  expect([comparisonDue(asked), asked.changes.on]).toEqual([{ base: undefined }, false])
})

test("the first report pins its base; a refresh asks for the same base and drops the old report", () => {
  const compared = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compared", report: makeReport(g) })
  expect(compared.changes).toMatchObject({ status: "ready", pinned: HEAD_ID })
  const later = { ...g, generatedAt: "2026-01-02T00:00:00.000Z" }
  const refreshed = send(compared, { type: "reindexed", index: buildIndex(later) })
  expect(refreshed.changes).toMatchObject({ status: "idle", report: undefined, pinned: HEAD_ID })
  expect(comparisonDue(refreshed)).toEqual({ base: HEAD_ID })
  // the answer for the replaced graph arrives late: it is dropped
  expect(send(refreshed, { type: "comparing" }, { type: "compared", report: makeReport(g) }).changes.report).toBeUndefined()
  expect(send(refreshed, { type: "comparing" }, { type: "compareFailed", graph: g.generatedAt, error: "x" }).changes.status).toBe("loading")
  expect(send(refreshed, { type: "comparing" }, { type: "compared", report: makeReport(later) }).changes.status).toBe("ready")
})

test("a report without a base pins nothing: the next comparison lets the server choose again", () => {
  const compared = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compared", report: makeReport(g, { base: null }) })
  expect(compared.changes).toMatchObject({ status: "ready", pinned: undefined })
})

test("picking a base asks for it and drops an answer for another one; 'Default' lets the server choose", () => {
  const snapshot = "snapshot:1766312345678-before"
  const compared = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compared", report: makeReport(g) })
  const picked = send(compared, { type: "pickBase", id: snapshot })
  expect(comparisonDue(picked)).toEqual({ base: snapshot })
  expect(send(picked, { type: "comparing" }, { type: "compared", report: makeReport(g) }).changes.status).toBe("loading")
  const info: BaseInfo = { kind: "snapshot", id: "1766312345678-before", name: "before", savedAt: "2026-12-21T10:00:00.000Z" }
  expect(send(picked, { type: "comparing" }, { type: "compared", report: makeReport(g, { base: info }) }).changes.status).toBe("ready")
  expect(comparisonDue(send(compared, { type: "pickBase", id: undefined }))).toEqual({ base: undefined })
})

test("the button shows and hides the changes once a report is there; a failed comparison is tried again", () => {
  const compared = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compared", report: makeReport(g) })
  expect(shownReport(compared)).toBeNull()
  const on = send(compared, { type: "toggleChanges" })
  expect(shownReport(on)).toBe(on.changes.report)
  expect(shownReport(send(on, { type: "toggleChanges" }))).toBeNull()
  const failed = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compareFailed", graph: g.generatedAt, error: "no" })
  expect(failed.changes).toMatchObject({ status: "failed", error: "no" })
  expect(comparisonDue(send(failed, { type: "toggleChanges" }))).toEqual({ base: undefined })
})

test("pressing the button opens the view 'changes' when there is something to compare with; pressing again leaves it", () => {
  const compared = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compared", report: makeReport(g) })
  const on = send(compared, { type: "toggleChanges" })
  expect(on.canvas.view).toBe("changes")
  expect(send(on, { type: "toggleChanges" }).canvas.view).toBe("overview")
  const none = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compared", report: makeReport(g, { base: null }) })
  expect(send(none, { type: "toggleChanges" }).canvas.view).toBe("overview")
})

test("the panel of a removed function and the code panel take each other's place; Esc closes it first", () => {
  const open = send(start(g, { panel: "a.js#f" }), { type: "openRemoved", id: "x.js#gone" })
  expect([open.removed, open.panel]).toEqual(["x.js#gone", undefined])
  expect(send(open, { type: "openPanel", id: "a.js#f" }).removed).toBeUndefined()
  expect(send({ ...open, canvas: { ...open.canvas, selection: ["a.js#f"] } }, { type: "escape" })).toMatchObject({ removed: undefined, canvas: { selection: ["a.js#f"] } })
})

test("a removed function belongs to one comparison only", () => {
  const open = send(start(g), bases(true), { type: "compared", report: makeReport(g) }, { type: "toggleChanges" },
    { type: "openRemoved", id: "x.js#gone" })
  expect(send(open, { type: "pickBase", id: undefined }).removed).toBeUndefined()
  expect(send(open, { type: "toggleChanges" }).removed).toBeUndefined()
  expect(send(open, { type: "reindexed", index: buildIndex(g) }).removed).toBeUndefined()
})
