import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { marksOf } from "../../web/src/changes/marks.js"
import { makeReport } from "../core/helpers/graph.js"
import { g, index, link, report } from "./helpers.js"

test("marks: a status per node, counts and an alert per file, the new links of a new cycle, the order of the view", () => {
  const marks = marksOf(report, index)
  expect(Object.fromEntries(marks.nodes)).toEqual({
    "a.js#f": { status: "changed" }, "a.js#g": { status: "rewired", noCallers: "sure" }, "b.js#h": { status: "added" },
    "c.js#k": { status: "moved" }, "t.test.js#t": { status: "added" } })
  expect(Object.fromEntries(marks.files)).toEqual({
    "a.js": { added: 0, changed: 2, alert: false }, "b.js": { added: 1, changed: 0, alert: false },
    "c.js": { added: 0, changed: 0, alert: true }, "d.js": { added: 0, changed: 0, alert: true }, "t.test.js": { added: 1, changed: 0, alert: false } })
  expect(marks.alertLinks).toEqual([{ from: "d.js", to: "c.js" }])
  expect(marks.order).toEqual(["a.js#g", "b.js#h", "t.test.js#t", "a.js#f"])      // a finding first, then added, changed
})

test("without a base every import in a cycle counts, once per pair, and a missing import marks its file", () => {
  const all = makeReport(g, { base: null, findings: [
    { kind: "cycle", state: "now", files: ["a.js", "b.js"],
      links: [link("a.js", "b.js"), link("a.js", "b.js"), link("b.js", "a.js")], newLinks: [] },
    { kind: "missing-import", state: "now", file: "c.js", specifier: "./gone" },
  ] })
  const marks = marksOf(all, index)
  expect(marks.alertLinks).toEqual([{ from: "a.js", to: "b.js" }, { from: "b.js", to: "a.js" }])
  expect(marks.files.get("c.js")?.alert).toBe(true)
  expect(marksOf(all, index)).toBe(marks)
  expect(marksOf(all, buildIndex(g))).not.toBe(marks)
})
