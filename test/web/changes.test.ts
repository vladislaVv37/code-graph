import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test, vi } from "vitest"
import type { BaseOption, ChangeReport, Finding, FindingState, NodeChange } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { fetchComparison } from "../../web/src/api.js"
import { buttonText, summaryLines } from "../../web/src/changes/summary.js"
import { ChangesBar } from "../../web/src/panels/ChangesBar.js"
import { noChanges, type ChangesState } from "../../web/src/screen.js"
import { makeGraph, makeReport } from "../core/helpers/graph.js"

const g = makeGraph({ nodes: ["a.js#f"], edges: [] })
const change = (status: NodeChange["status"], n: number): NodeChange[] => Array.from({ length: n }, (_, i) => ({ status, id: `a.js#${status}${i}` }))
const finding = (state: FindingState): Finding => ({ kind: "missing-import", state, file: "a.js", specifier: "./gone.js" })
const ready = (report: ChangeReport): ChangesState => ({ ...noChanges, wanted: true, status: "ready", report })

test("a comparison catches up with a refresh in another tab without reindexing or mixing two graphs", async ({ onTestFinished }) => {
  const report = makeReport(g)
  const fetch = vi.fn(async (path: string) => Response.json(path === "/api/graph" ? g : report))
  vi.stubGlobal("fetch", fetch)
  onTestFinished(() => { vi.unstubAllGlobals() })
  expect(await fetchComparison(g.generatedAt)).toEqual({ report })
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/changes"])
  fetch.mockClear()
  expect(await fetchComparison("older", "session")).toEqual({ report, updated: g })
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/changes?base=session", "/api/graph"])
  fetch.mockResolvedValueOnce(Response.json(report)).mockResolvedValueOnce(Response.json({ ...g, generatedAt: "newer" }))
  await expect(fetchComparison("older")).rejects.toThrow(/Refresh/)
})

test("the button says what a press will do", () => {
  expect(buttonText(noChanges, m)).toBe("Compare")
  expect(buttonText({ ...noChanges, wanted: true }, m)).toBe("Comparing…")
  expect(buttonText({ ...noChanges, wanted: true, status: "loading" }, m)).toBe("Comparing…")
  expect(buttonText(ready(makeReport(g, { nodes: change("added", 3), findings: [finding("new"), finding("old")] })), m)).toBe("Changes 4")
  expect(buttonText(ready(makeReport(g, { base: null, findings: [finding("now"), finding("now")] })), m)).toBe("Findings 2")
  expect(buttonText({ ...noChanges, wanted: true, status: "failed" }, m)).toBe("Compare again")
})

test("the summary says since when, how much, and what is affected", () => {
  const nodes = [...change("added", 3), ...change("changed", 5), ...change("rewired", 2), ...change("moved", 1), ...change("removed", 1)]
  const affected = { entryPoints: 4, functions: 17, tests: 6, uses: 0, unsureEntryPoints: 0, unsureFunctions: 0, notCounted: 0 }
  expect(summaryLines(makeReport(g, { nodes, affected, findings: [finding("new"), finding("new"), finding("new"), finding("old")] }), true, m)).toEqual([
    "Since HEAD: 3 added · 5 changed · 2 calls changed · 1 moved · 1 removed · 3 findings",
    "Affected: 4 entry points and 17 functions (6 tests)"])
  expect(summaryLines(makeReport(g, { findings: [finding("new")] }), true, m)).toEqual(["Since HEAD: no function changed · 1 finding"])
  expect(summaryLines(makeReport(g, { base: null, findings: [finding("now")] }), false, m)).toEqual([
    "Nothing to compare with: this folder is not in a git repository and has no snapshot.",
    "1 finding in the current state. Save a snapshot now; after the next change Refresh shows what changed."])
  expect(summaryLines(makeReport(g, { base: null }), true, m)[1]).toBe("Save a snapshot now; after the next change Refresh shows what changed.")
})

test("the bar: the button, the earlier states with 'Default' first, the snapshot button", () => {
  const head: BaseOption = { id: `git:${"a".repeat(40)}`, info: { kind: "git", commit: "a".repeat(40), label: "HEAD", subject: "First", why: "uncommitted" } }
  const html = renderToStaticMarkup(createElement(ChangesBar, {
    changes: { ...ready(makeReport(g, { nodes: change("added", 2) })), options: [head], pinned: head.id, on: true },
    onToggle() {}, onPick() {}, onSnapshot() {} }))
  expect(html).toMatch(/data-testid="btn-changes"[^>]*aria-pressed="true"[^>]*>Changes 2</)
  expect(html).toMatch(/<option value="">Default<\/option><option value="git:a{40}" selected="">HEAD \(aaaaaaa\)<\/option>/)
  expect(html).toContain('data-testid="btn-snapshot"')
  const off = renderToStaticMarkup(createElement(ChangesBar, { changes: noChanges, onToggle() {}, onPick() {}, onSnapshot() {} }))
  expect(off).not.toContain("base-picker")
})
