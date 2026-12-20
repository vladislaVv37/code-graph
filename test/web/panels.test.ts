import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, expect, test, vi } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { NodeSource } from "../../src/core/model.js"
import { CodeView, type CodeAnswer } from "../../web/src/panels/CodePanel.js"
import { Health, HealthList } from "../../web/src/panels/Health.js"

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
  const some = { ...stats, unresolvedImports: [{ file: "a.js", specifier: "./x" }], unlinkedReferences: 2, skippedFiles: 1, dynamicCalls: 5, unresolvedMemberCalls: 8 }
  expect(badge(some)).toMatch(/aria-label="Index health: 4 warnings"[^>]*>⚠ 4</)
  expect(badge(some)).toContain('aria-expanded="false"')
  const list = text(renderToStaticMarkup(createElement(HealthList, { stats: some })))
  expect(list).toBe("Unresolved imports1a.js: ./xReferences to non-nodes2Skipped files1Dynamic calls5Unresolved method calls8")
})
