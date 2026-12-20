import { expect, test } from "vitest"
import { fileView } from "../../src/core/graph/fileView.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { G1 } from "./helpers/graph.js"

test("files and aggregated links", () => {
  const v = fileView(buildIndex(G1))
  expect(v.files.find((f) => f.path === "c.js")).toEqual({ path: "c.js", functions: 2, entryPoints: 0, isTest: false })
  expect(v.files.find((f) => f.path === "a.js")).toMatchObject({ functions: 1, entryPoints: 1 })
  expect(v.links).toEqual([
    { from: "a.js", to: "b.js", count: 1, unsureOnly: false },
    { from: "b.js", to: "c.js", count: 1, unsureOnly: false },
    { from: "d.js", to: "b.js", count: 1, unsureOnly: true },
    { from: "t.test.js", to: "b.js", count: 1, unsureOnly: false },
  ])
})
