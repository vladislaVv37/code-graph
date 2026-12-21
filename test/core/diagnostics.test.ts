import { expect, test } from "vitest"
import { buildReport } from "../../src/core/changes/report.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { tree } from "./helpers/tree.js"

const graph = (files: Record<string, string>, ignore?: string[]) => indexProject(tree(files), { ignore })

test("Astro pages count as unsupported and respect Windows ignore masks", () => {
  const src = { "pages/product.astro": "---\nimport { product } from '../lib'\n---\n{product()}", "lib.js": "export function product(){}" }
  expect(graph(src).skipped).toEqual([{ path: "pages/product.astro", reason: "unsupported" }])
  expect(graph(src, ["pages\\**"]).skipped).toEqual([])
})

test("a broken template cannot turn an intact function into a sure new finding or a lost call", () => {
  const good = "function calc(){ return 42 }\nexport function price(){\n const s = \x60abc\x60\n return calc()\n}"
  const ok = graph({ "price.js": good })
  const bad = graph({ "price.js": good.replace("abc\x60", "abc") })
  expect(bad.stats.syntaxErrors).toMatchObject([{ file: "price.js", line: 5, code: 1160 }])
  expect(bad.nodes.map(n => n.name)).toContain("calc")
  for (const [a, b] of [[ok, bad], [bad, ok]]) {
    const report = buildReport(a, b, null, null)
    expect(report.warnings.join(" ")).toMatch(/price\.js:5:\d+.*TS1160/)
    expect(report.edges).toEqual({ added: [], removed: [] })
    expect(report.nodes).toEqual([])
    expect(report.findings.filter(f => f.kind === "no-callers")).toEqual([])
  }
})

test("a syntax error in a caller cannot orphan a function in another file", () => {
  const prices = { "price.js": "function price(){return 1}" }
  const before = graph({ ...prices, "buy.js": "const s = 'ok'\nprice()" })
  const after = graph({ ...prices, "buy.js": "const s = \x60ok\nprice()" })
  const report = buildReport(before, after, null, null)
  expect(report.warnings.join(" ")).toContain("buy.js:")
  expect(report.findings).not.toContainEqual(expect.objectContaining({ node: "price.js#price", state: "new" }))
})

test("a syntax error cannot turn an existing import cycle into a new one on every refresh", () => {
  const bad = graph({ "a.ts": "import './b'; const invalid = ;", "b.ts": "import './a'" })
  const report = buildReport(bad, bad, null, null)
  expect(report.files).toEqual([])
  expect(report.findings.filter(f => f.state === "new")).toEqual([])
})

test("a partially parsed handler cannot make a route in an intact file count as removed or added", () => {
  const app = { "server.ts": "import { list } from './handlers'; app.get('/items', list)" }
  const good = graph({ ...app, "handlers.ts": "export function list(){}" })
  const bad = graph({ ...app, "handlers.ts": "const s = \`unfinished\nexport function list(){}" })
  expect(good.entryPoints.map(e => e.label)).toContain("GET /items")
  for (const [a, b] of [[good, bad], [bad, good]]) {
    expect(buildReport(a, b, null, null).entryPoints).toEqual({ added: [], changed: [], removed: [] })
  }
})

test("reports the source lines of every unlinked, dynamic and unresolved member call", () => {
  const g = graph({ "lib.js": [
    "export function pick(o,k){",
    " o[k](); o[k]();",
    " o.unknown()",
    "}",
    "const s = (()=>({run(){}}))()",
    "s.run()",
  ].join("\n") })
  expect(g.stats.callSites).toEqual([{ file: "lib.js", dynamic: [2, 2], unresolved: [3], unlinked: [6] }])
  expect(g.stats.dynamicCalls).toBe(2)
})

test("ignore masks accept both separators, report misses, and store the effective masks", () => {
  const g = graph({
    "codegraph.config.json": JSON.stringify({ignore:["lib\\old\\**", "outdated/**"]}),
    "src/legacy/file.ts":"1", "lib/old/other.ts":"2", "main.js":"3",
  },["src\\legacy\\**","none.js"])
  expect(g.files.map(f => f.path)).toEqual(["main.js"])
  expect(g.stats.unmatchedIgnore).toEqual(["none.js", "outdated/**"])
  expect(g.analysis.ignore).toEqual(["src/legacy/**","none.js"])
})

test("the config refuses malformed masks, typos and incomplete entry points", () => {
  for (const [key, value] of Object.entries({
    ignore: "lib/**", ignroe: ["lib/**"], testFiles: [42], entryPoints: [{label: "no file"}],
  })) {
    expect(() => graph({ "codegraph.config.json": JSON.stringify({ [key]: value }) })).toThrow(key)
  }
  expect(() => graph({ "codegraph.config.json": '{"entryPoints":[{"file":"a.js","funciton":"x"}]}', "a.js":"function x(){}" })).toThrow("funciton")
})

test("browser user data stays out of application graphs without hiding arbitrary Edge or Extensions folders", () => {
  const g = graph({
    "Edge/User Data/Default/Extensions/sample/lib.js": "boot()",
    "profile/Local State": "{}", "profile/Default/Preferences": "{}", "profile/Default/app.js": "boot()",
    "src/Edge/app.js": "start()", "src/Extensions/lib.ts": "go()",
  })
  expect(g.files.map(f => f.path)).toEqual(["src/Edge/app.js","src/Extensions/lib.ts"])
  expect(g.stats.profileFolders).toEqual(["Edge/User Data", "profile"])
})
