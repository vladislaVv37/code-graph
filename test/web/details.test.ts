import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { codeLanguage, editorLink, healthWarnings, neighbours, notCountedSites } from "../../web/src/details.js"
import { G1, makeGraph } from "../core/helpers/graph.js"

const shop = buildIndex(indexProject("test/fixtures/shop"))
const PRICE = "src/price.js#priceOf"

test("health warnings", () => {
  const base = shop.graph.stats
  expect(healthWarnings({ ...base, unresolvedImports: [], unlinkedReferences: 0, skippedFiles: 0 })).toBe(0)
  expect(healthWarnings({ ...base, unresolvedImports: [{ file: "a.js", specifier: "./x" }], unlinkedReferences: 2, skippedFiles: 1 })).toBe(4)
})

test("direct neighbours: once each, unsure-only marked, ordered by name", () => {
  const n = neighbours(shop, PRICE)
  expect(n.callers.map((c) => c.id)).toEqual([
    "bin/report.js#<module>", "test/price.test.js#<module>", "src/items.js#listItems", "src/cart.js#total"])
  expect(n.callees.map((c) => c.id)).toEqual(["src/price.js#base", "src/util.js#round"])
  expect(n.callers.every((c) => !c.unsureOnly)).toBe(true)
  expect(neighbours(shop, "src/hub.js#hub.send").callers).toEqual([
    { id: "src/legacy.js#notify", name: "notify", file: "src/legacy.js", unsureOnly: true }])
})

test("the editor link encodes the path and keeps the drive letter", () => {
  expect(editorLink("D:\\Мои проекты\\shop", "src/price.js", 3))
    .toBe(`vscode://file/D:/${encodeURIComponent("Мои проекты")}/shop/src/price.js:3`)
  expect(editorLink("/home/u/my app", "src/a#b.ts", 12)).toBe("vscode://file/home/u/my%20app/src/a%23b.ts:12")
})

test("a neighbour linked by a sure and an unsure edge is not unsure-only; the node itself and unknown ids are left out", () => {
  const g = buildIndex(makeGraph({
    nodes: ["a.js#f", "a.js#g"],
    edges: [["a.js#f", "a.js#g", "call", "unsure"], ["a.js#f", "a.js#g", "ref"], ["a.js#g", "a.js#g"], ["gone.js#x", "a.js#g"]],
  }))
  expect(neighbours(g, "a.js#g")).toEqual({ callers: [{ id: "a.js#f", name: "f", file: "a.js", unsureOnly: false }], callees: [] })
  expect(neighbours(shop, "gone.js#f")).toEqual({ callers: [], callees: [] })
})

test("the sites that were not counted for a node, by file and line", () => {
  expect(notCountedSites(shop, "src/hub.js#hub.find")).toEqual([{ file: "src/legacy.js", line: 9 }])
  expect(notCountedSites(shop, PRICE)).toEqual([])
  expect(notCountedSites(buildIndex(G1), "b.js#parse")).toEqual([{ file: "c.js", line: 3 }, { file: "d.js", line: 9 }])
})

test("TypeScript files are highlighted as TypeScript, every other file as JavaScript", () => {
  expect(["a.ts", "a.tsx", "a.mts", "a.cts"].map(codeLanguage)).toEqual(["typescript", "typescript", "typescript", "typescript"])
  expect(["a.js", "a.jsx", "a.mjs", "a.cjs", "src/a.ts.js"].map(codeLanguage)).toEqual(["javascript", "javascript", "javascript", "javascript", "javascript"])
})
