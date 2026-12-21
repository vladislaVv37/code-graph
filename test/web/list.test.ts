import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import type { ChangeReport } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { listSections, rowRequests } from "../../web/src/changes/list.js"
import { summaryLines } from "../../web/src/changes/summary.js"
import { ChangeList } from "../../web/src/panels/ChangeList.js"
import { shownReport } from "../../web/src/screen.js"
import { buildCanvas } from "../../web/src/state.js"
import { makeGraph, makeReport } from "../core/helpers/graph.js"
import { bases, g, index, link, send, start } from "./helpers.js"

const earlier = (name: string, file: string) => ({ kind: "function" as const, name, file, startLine: 3, endLine: 5, signature: `${name}()` })
const full = makeReport(g, {
  nodes: [
    { status: "changed", id: "a.js#f", node: earlier("f", "a.js") }, { status: "rewired", id: "a.js#g" }, { status: "added", id: "b.js#h" },
    { status: "moved", id: "c.js#k", before: "old.js#k" }, { status: "removed", id: "x.js#gone", node: earlier("gone", "x.js") },
  ],
  entryPoints: { added: ["route:GET /users"], changed: [], removed: [] },
  findings: [
    { kind: "cycle", state: "new", files: ["c.js", "d.js"], links: [link("c.js", "d.js"), link("d.js", "c.js")], newLinks: [link("d.js", "c.js")] },
    { kind: "layer", state: "new", fromLayer: "ui", toLayer: "db", from: "a.js", to: "c.js", lines: [4], edges: [] },
    { kind: "no-callers", state: "new", node: "a.js#g", certainty: "sure", reason: "local" },
    { kind: "no-callers", state: "new", node: "b.js#h", certainty: "unsure", reason: "exported" },
    { kind: "no-callers", state: "old", node: "d.js#old", certainty: "unsure", reason: "exported" },
  ],
  warnings: ["The settings differ between the two states (.gitignore): the set of files and the entry points may differ for that reason."],
})
const shape = (report: ChangeReport) => listSections(report, index, true, m).sections.map((s) => [s.key, s.title, s.folded, s.rows.map((r) => `${r.sign} ${r.text}${r.detail ? ` | ${r.detail}` : ""}`)])

test("the list: findings first, the unsure ones folded, then the statuses, then what was there before", () => {
  expect(shape(full)).toEqual([
    ["findings", "Findings (3)", false, ["! c.js → d.js → c.js | Import cycle", "! ui → db | a.js:4 imports c.js", "∅ g | a.js:2"]],
    ["possibly-unused", "Possibly unused (1)", true, ["∅ h | Exported, no callers in this project"]],
    ["added", "Added (1)", false, ["+ h | b.js"]],
    ["changed", "Changed (1)", false, ["~ f | a.js"]],
    ["rewired", "Calls changed (1)", false, ["~ g | a.js"]],
    ["moved", "Moved (1)", false, ["→ k | was old.js"]],
    ["removed", "Removed (1)", false, ["− gone | x.js"]],
    ["entry-points", "Entry points (1)", false, ["+ route GET /users"]],
    ["before", "Already there before (1)", true, ["∅ old | Exported, no callers in this project"]],
  ])
  expect(listSections(full, index, true, m).notes).toEqual([
    "Warning: The settings differ between the two states (.gitignore): the set of files and the entry points may differ for that reason.",
    'Layer rules: none. Add "layers" to codegraph.config.json to check them (README, Configuration).'])
})

test("top-level code is named in words; without a base the list says what to do", () => {
  const top = makeGraph({ nodes: ["src/x.ts#<module>"], edges: [] })
  const report = makeReport(top, { nodes: [{ status: "changed", id: "src/x.ts#<module>" }] })
  expect(listSections(report, buildIndex(top), true, m).sections[0].rows[0].text).toBe("top-level code of src/x.ts")
  expect(listSections(makeReport(g, { base: null, layers: [] }), index, false, m)).toEqual({
    sections: [], notes: ["Nothing to compare with: this folder is not in a git repository and has no snapshot."] })
})

test("an unusable earlier state is not described as a missing snapshot", () => {
  const report = makeReport(g, { base: null, layers: [], warnings: ["The newest snapshot was not used."] })
  const header = "No earlier state is available for comparison."
  expect(summaryLines(report, false, m)[0]).toBe(header)
  expect(listSections(report, index, false, m).notes).toEqual(["Warning: The newest snapshot was not used.", header])
})

test("a click on a row: a drawn node is selected where it is, another one opens its beam, a finding shows its files in the overview", () => {
  const screen = send(start(g), bases(true), { type: "pictured" }, { type: "comparing" }, { type: "compared", report: full }, { type: "toggleChanges" })
  const model = buildCanvas(screen.index, screen.canvas, 40, shownReport(screen))
  expect(rowRequests(screen, model, { node: "a.js#f" })).toEqual([
    { type: "act", action: { type: "select", ids: ["a.js#f"] } }, { type: "reveal", target: { node: "a.js#f" } }])
  expect(rowRequests(screen, model, { node: "c.js#k" })).toEqual([
    { type: "act", action: { type: "showBeam", targets: ["c.js#k"] } }, { type: "reveal", target: { node: "c.js#k" } }])
  expect(rowRequests(screen, model, { files: ["c.js", "d.js"] })).toEqual([
    { type: "act", action: { type: "overview" } }, { type: "reveal", target: { files: ["c.js", "d.js"] } }])
  expect(rowRequests(screen, model, { removed: "x.js#gone" })).toEqual([{ type: "openRemoved", id: "x.js#gone" }])
  expect(rowRequests(screen, model, null)).toEqual([])
  const shown = send(screen, ...rowRequests(screen, model, { files: ["c.js", "d.js"] }))
  expect([shown.canvas.view, shown.reveal?.ids]).toEqual(["overview", ["file:c.js", "file:d.js"]])
})

test("entry rows select their functions, and removed entries have no action", () => {
  const report = makeReport(g, { entryPoints: { added: [], changed: ["route:GET /users"], removed: [g.entryPoints[0]] } })
  const [current, gone] = listSections(report, index, true, m).sections[0].rows
  const screen = start(g)
  expect(rowRequests(screen, buildCanvas(index, screen.canvas), current.target)).toEqual([
    { type: "act", action: { type: "select", ids: ["a.js#f"] } }, { type: "reveal", target: { nodes: ["a.js#f"] } },
  ])
  expect(gone.target).toBeNull()
  const html = renderToStaticMarkup(createElement(ChangeList, { report, index, inGit: true, onRow() {} }))
  expect(html).toContain('data-testid="change-list"')
  expect(html).toMatch(/<button [^>]*data-sign="~"/)
  expect(html).toMatch(/<div [^>]*data-sign="−"/)
})

test("formerly known and possible findings start folded and links and missing files precede local findings", () => {
  const report = makeReport(g, { findings: [
    { kind: "unimported-file", state: "new", file: "b.js" },
    { kind: "missing-import", state: "new", file: "a.js", specifier: "./lost" },
    full.findings[3], full.findings[4],
  ] })
  const { sections } = listSections(report, index, true, m)
  expect(sections[0].rows.map(row => [row.text, row.target])).toEqual([
    ["a.js imports ./lost", { files: ["a.js"] }], ["b.js", { files: ["b.js"] }],
  ])
  const html = renderToStaticMarkup(createElement(ChangeList, { report, index, inGit: true, onRow() {} }))
  expect(html.match(/<details\b/g)).toHaveLength(2)
  expect(html).not.toContain(" open=")
})
