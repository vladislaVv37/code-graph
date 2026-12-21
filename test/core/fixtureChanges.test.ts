import { cpSync } from "node:fs"
import { expect, test } from "vitest"
import { buildReport } from "../../src/core/changes/report.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { readLayerRules } from "../../src/core/indexer/projectConfig.js"
import { diskView } from "../../src/core/view/disk.js"
import { changeCount } from "../../web/src/changes/summary.js"
import { tree } from "./helpers/tree.js"

test("the two states of the changes fixture give the report the browser tests expect", () => {
  const before = indexProject("test/fixtures/changes/before")
  const root = tree({})
  cpSync("test/fixtures/changes/before", root, { recursive: true })
  cpSync("test/fixtures/changes/after", root, { recursive: true })
  const after = indexProject(root)
  const report = buildReport(before, after, readLayerRules(diskView(root)), { kind: "session", startedAt: "" })
  expect(report.nodes.map((c) => `${c.status} ${c.id}`)).toEqual([
    "changed src/db/users.js#findAll", "added src/db/users.js#findPaged", "changed src/services/user.js#listUsers",
    "added src/services/user.js#pageSize", "added src/services/user.js#formatDate", "changed src/ui/list.js#showUsers",
    "removed src/services/user.js#legacyList"])
  expect(report.findings.map((f) => `${f.kind} ${f.state}${f.kind === "no-callers" ? ` ${f.node} ${f.certainty}` : f.kind === "layer" ? ` ${f.fromLayer} → ${f.toLayer}` : ""}`)).toEqual([
    "cycle new", "layer new db → services", "layer new ui → db",
    "no-callers new src/services/user.js#formatDate sure", "no-callers new src/services/sort.js#byName unsure"])
  expect(changeCount(report)).toBe(12)
  expect(report.files.map((f) => `${f.status} ${f.path}`)).toEqual(["changed src/db/users.js", "changed src/services/user.js", "changed src/ui/list.js"])
})
