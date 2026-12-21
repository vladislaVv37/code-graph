import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, expect, test, vi } from "vitest"
import { lineDiff } from "../../src/core/changes/lineDiff.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { NodeSource } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { whatChanged } from "../../web/src/changes/whatChanged.js"
import { CodeView, type CodeAnswer } from "../../web/src/panels/CodePanel.js"
import { Health, HealthList } from "../../web/src/panels/Health.js"
import { RemovedView, type RemovedCode } from "../../web/src/panels/RemovedPanel.js"
import { WhatChangedView, type LinesAnswer } from "../../web/src/panels/WhatChanged.js"
import { tree } from "../core/helpers/tree.js"
import { changedFixture } from "./helpers.js"

const shop = buildIndex(indexProject("test/fixtures/shop"))
const PRICE = "src/price.js#priceOf"
const PRICE_CODE = "function priceOf(item) {\n  return round(base(item) * 1.2)\n}"

const ready = (source: Partial<NodeSource> = {}): CodeAnswer => ({
  status: "ready",
  source: { id: PRICE, file: "src/price.js", startLine: 3, endLine: 5, code: PRICE_CODE, stale: false, ...source },
})
const panel = (answer: CodeAnswer, id = PRICE, refreshing = false) => renderToStaticMarkup(createElement(CodeView, {
  index: shop, id, answer, refreshing, onRefresh() {}, onClose() {}, onSelect() {},
}))
/** The text of the markup, without the tags. */
const text = (html: string) => html.replace(/<[^>]*>/g, "")

afterEach(() => { vi.restoreAllMocks() })

test("the code panel shows where the node is, its signature, doc, highlighted code and direct neighbours", () => {
  const html = panel(ready())
  expect(html).toContain('data-testid="code-panel"')
  expect(html).toContain('aria-label="Code of priceOf"')
  expect(text(html)).toContain("src/price.js:3-5")
  expect(text(html)).toContain("priceOf(item)")
  expect(text(html)).toContain("Цена товара с наценкой.")
  expect(html).toContain('<span class="hljs-keyword">return</span>')
  expect(text(html)).toContain("Callers (4)")
  expect(text(html)).toContain("Calls (2)")
  expect(html).toMatch(/<a class="panel-link" href="vscode:\/\/file\/[^"]+\/test\/fixtures\/shop\/src\/price\.js:3">Open in VS Code<\/a>/)
  expect(html).toContain('aria-label="Close the code panel"')
  expect(html.match(/class="name-button"/g)).toHaveLength(6)             // each neighbour's name is its own button
  expect(text(html)).not.toMatch(/External calls|Not counted|File changed after indexing|Loading the code/)
  expect(html).not.toContain("btn-refresh-panel")
})

test("data readers, import sites and the declared function name are visible in the code panel", () => {
  const index = buildIndex(indexProject(tree({
    "settings.ts": "export const fee = 4",
    "app.ts": "import {fee} from './settings'\nexport const pay = function calculate(){return fee}",
    "types.ts": "import type {fee} from './settings'",
  })))
  const show = (id: string) => text(renderToStaticMarkup(createElement(CodeView, {
    index, id, answer: { status: "loading" }, refreshing: false, onRefresh() {}, onClose() {}, onSelect() {},
  })))
  const module = show("settings.ts#<module>")
  expect(module).toContain("Callers (0)")
  expect(module).toContain("Data readers (1)")
  expect(module).toContain("calculate (pay)")
  expect(module).toContain("Direct import sites (2)")
  expect(module).toContain("types.ts:1 (type only)")
  const reader = show("app.ts#pay")
  expect(reader).toContain("calculate (pay)")
  expect(reader).toContain("Calls (0)")
  expect(reader).toContain("Data sources (1)")
})

test("the lines of the panel are the ones the server answered with", () => {
  expect(text(panel(ready({ startLine: 4, endLine: 6 })))).toContain("src/price.js:4-6")
  expect(text(panel({ status: "loading" }))).not.toContain("src/price.js:3-5")
})

test("a stale answer is flagged with a refresh button that is disabled while a refresh runs", () => {
  const html = panel(ready({ stale: true }))
  expect(text(html)).toContain("File changed after indexing")
  expect(html).toMatch(/<button type="button" class="button" data-testid="btn-refresh-panel">Refresh<\/button>/)
  expect(panel(ready({ stale: true }), PRICE, true)).toMatch(/data-testid="btn-refresh-panel" disabled=""/)
})

test("a neighbour only through unsure links is marked; external calls and the calls not counted have their sections", () => {
  expect(text(panel(ready(), "src/hub.js#hub.send"))).toContain("notify ?")
  expect(panel(ready(), "src/hub.js#hub.send")).toContain('title="Linked only through unsure links"')
  const find = text(panel(ready(), "src/hub.js#hub.find"))
  expect(find).toContain("Not counted: 1 name-only call on untyped values")
  expect(find).toContain("src/legacy.js:9")
  const server = text(panel(ready(), "server.js#<module>"))
  expect(server).toContain("External calls")
  expect(server).toMatch(/expressdefault/)                               // the module, then the name; a single call has no count
  expect(server).not.toContain("1 call")
})

test("while the code is on its way the panel says so; a failed request is a sentence", () => {
  expect(panel({ status: "loading" })).toContain('<p class="panel-note" role="status">Loading the code…</p>')
  const failed = panel({ status: "failed", message: "Unknown node: x" })
  expect(failed).toContain('role="alert"')
  expect(text(failed)).toContain("Could not load the code: Unknown node: x.")
  expect(failed).not.toContain('class="code"')
})

test("the code is the only markup inserted; it is escaped by the highlighter", () => {
  const html = panel(ready({ code: 'const a = "<script>alert(1)</script>"' }))
  expect(html).not.toContain("<script>")
  expect(html).toContain("&lt;script&gt;")
})

test("JSX in a .tsx file is highlighted and nothing is logged", () => {
  const error = vi.spyOn(console, "error"), warn = vi.spyOn(console, "warn"), log = vi.spyOn(console, "log")
  const html = panel(ready({ file: "src/view.tsx", code: 'const view = (name: string) => <div className="x">{name}</div>' }))
  expect(html).toContain('<span class="hljs-keyword">const</span>')
  expect(html).toMatch(/class="hljs-tag"/)
  expect(error).not.toHaveBeenCalled()
  expect(warn).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalled()
})

test("the health badge has a check mark at zero, the number of warnings otherwise; the list names each warning", () => {
  const stats = shop.graph.stats
  const badge = (s: typeof stats) => renderToStaticMarkup(createElement(Health, { stats: s })).match(/<button[^>]*>[^<]*<\/button>/)![0]
  expect(badge({ ...stats, unresolvedImports: [], unlinkedReferences: 0, skippedFiles: 0 })).toMatch(/aria-label="Index health: no warnings"[^>]*>✓</)
  // An index saved before call sites were collected still has usable counts.
  const some = { ...stats, callSites: undefined, unresolvedImports: [{ file: "a.js", specifier: "./x" }], unlinkedReferences: 2, skippedFiles: 1, dynamicCalls: 5, unresolvedMemberCalls: 8 }
  expect(badge(some)).toMatch(/aria-label="Index health: 4 warnings"[^>]*>⚠ 4</)
  expect(badge(some)).toContain('aria-expanded="false"')
  const list = text(renderToStaticMarkup(createElement(HealthList, { stats: some })))
  expect(list).toBe("Unresolved imports1a.js: ./xReferences to non-nodes2Skipped files1Dynamic calls5Unresolved method calls8")
})

const { index, report } = changedFixture()
const words = (node: ReactNode) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
const view = (id: string, lines: LinesAnswer, inGit = false) =>
  createElement(WhatChangedView, { what: whatChanged(report, index, id)!, inGit, lines, onSelect() {} })

test("without the earlier code 'What changed' names the reason and shows what the graph knows", () => {
  const shown = words(view("svc.js#listUsers", { status: "none", reason: "snapshot" }))
  expect(shown).toContain("Line-by-line comparison needs a git commit. This base is a snapshot: it keeps the graph, not the code.")
  expect(shown).toContain("Signature before listUsers(page) Signature now listUsers(page, size)")
  expect(shown).toContain("was lines 40–51 (12 lines), now lines 40–54 (15 lines)")
  expect(shown).toContain("Calls added (1) findPaged")
  expect(shown).toMatch(/Calls removed \(2\) findAll .*byName/)
  expect(shown).not.toContain("Description before")                       // the description is the same
  const body = words(view("db.js#findAll", { status: "none", reason: "session" }))
  expect(body).toContain("This base is the start of the session")
  expect(body).toContain("The body changed. The signature, the description and the calls are the same.")
  expect(body).not.toContain("was lines")
})

test("with the earlier code 'What changed' shows the lines with their numbers and signs", () => {
  const rows = lineDiff("function f() {\n  return 1\n}", "function f() {\n  return 2\n}")!
  const html = renderToStaticMarkup(view("svc.js#listUsers", { status: "ready", rows, beforeStart: 40, afterStart: 40 }))
  expect(html.match(/data-kind="[a-z]+"/g)).toEqual(['data-kind="same"', 'data-kind="removed"', 'data-kind="added"', 'data-kind="same"'])
  expect(words(view("svc.js#listUsers", { status: "ready", rows, beforeStart: 40, afterStart: 40 }))).toMatch(/41 − return 1 .*41 \+ return 2/)
})

test("a removed function shows where it stood, its signature and who called it; its code only with a commit", () => {
  const removed = (code: RemovedCode) => words(createElement(RemovedView, { report, index, id: "svc.js#legacyList", code, onClose() {}, onSelect() {} }))
  const shown = removed({ status: "none", text: m.ui.removedNoCode })
  expect(shown).toContain("legacyList")
  expect(shown).toContain("was in svc.js, lines 60–62")
  expect(shown).toContain("Called by (1) show")
  expect(shown).toContain("The code of a removed function is shown only when you compare with a git commit.")
  const source: NodeSource = { id: "svc.js#legacyList", file: "svc.js", startLine: 60, endLine: 62, code: "export function legacyList() {\n  return findAll()\n}", stale: false }
  expect(removed({ status: "ready", source })).toMatch(/return findAll ?\(\)/)   // the highlighter wraps a called name in a tag of its own
})

test("a changed function gets the two tabs only while the changes are shown", () => {
  const props = { index, id: "svc.js#listUsers", answer: { status: "loading" } as CodeAnswer, refreshing: false, onRefresh() {}, onClose() {}, onSelect() {} }
  expect(renderToStaticMarkup(createElement(CodeView, props))).not.toContain("tab-changes")
  expect(renderToStaticMarkup(createElement(CodeView, { ...props, changes: { report, inGit: true } }))).toContain('data-testid="tab-changes"')
  expect(renderToStaticMarkup(createElement(CodeView, { ...props, id: "svc.js#findPaged", changes: { report, inGit: true } }))).not.toContain("tab-changes")
})

test("the code comparison starts on What changed and prints source text literally", () => {
  const html = renderToStaticMarkup(createElement(CodeView, {
    index, id: "svc.js#listUsers", answer: { status: "loading" }, refreshing: false, changes: { report, inGit: true },
    onRefresh() {}, onClose() {}, onSelect() {},
  }))
  expect(html).toMatch(/data-testid="tab-changes"[^>]*aria-selected="true"/)
  expect(html).toMatch(/data-testid="tab-code"[^>]*aria-selected="false"/)
  const rows = lineDiff("const tag = '<a>'", "const tag = '<b>'")!
  const diff = renderToStaticMarkup(view("db.js#findAll", { status: "ready", rows, beforeStart: 4, afterStart: 15 }))
  expect(diff).toContain("&lt;a&gt;")
  expect(diff).toContain("&lt;b&gt;")
  expect(diff).not.toContain("<b>")
})
