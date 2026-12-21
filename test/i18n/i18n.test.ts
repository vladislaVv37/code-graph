import { readFileSync } from "node:fs"
import { expect, test } from "vitest"
import { baseLong, basePick, baseShort, cycleRing, earlierPlace, findingLabel, layerDetail, nodeTitle } from "../../src/core/changes/titles.js"
import type { BaseInfo } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"

test("summary strings", () => {
  expect(m.affected(9, 14, 2)).toBe("Affected: 9 entry points and 14 functions (2 via unsure links)")
  expect(m.affected(1, 1, 0)).toBe("Affected: 1 entry point and 1 function")
  expect(m.affected(3, 4, 0)).toBe("Affected: 3 entry points and 4 functions")
  expect(m.affected(0, 0, 0)).toBe("Affected: 0 entry points and 0 functions")
  expect(m.affected(0, 1, 1)).toBe("Affected: 0 entry points and 1 function (1 via unsure links)")
  expect([m.uses(1), m.uses(2)]).toEqual(["Uses: 1 function", "Uses: 2 functions"])
  expect([m.notCounted(1), m.notCounted(4)]).toEqual([
    "Not counted: 1 name-only call on untyped values", "Not counted: 4 name-only calls on untyped values"])
  expect(m.tests(1)).toBe("In test files: 1")
})
test("canvas labels", () => {
  expect(m.ui.affectedInFile(2)).toBe("in beam: 2")
  expect(m.ui.nodesOnCanvas(12)).toBe("Nodes on canvas: 12")
  expect([m.ui.moreFunctions(1), m.ui.moreFunctions(3)]).toEqual(["1 more function", "3 more functions"])
  expect([m.ui.moreAbove(125), m.ui.moreBelow(7)]).toEqual(["125 more above", "7 more below"])
})

test("earlier state errors and missing objects", () => {
  expect(m.changes.baseNotFound("x")).toBe("No such earlier state: x. Name a git revision, a snapshot or a graph file.")
  expect(m.changes.notComparable("schema", "1", "2")).toBe("That graph has schema 1; this version writes schema 2. Make a new snapshot.")
  expect(m.changes.warnMissing("a.js")).toBe("The earlier content of a.js is not in the repository (a partial clone); these files count as absent.")
})

test("the lines of a change report", () => {
  expect([m.changes.affected(4, 17, 6), m.changes.affected(1, 1, 1), m.changes.affected(0, 2, 0)]).toEqual([
    "Affected: 4 entry points and 17 functions (6 tests)", "Affected: 1 entry point and 1 function (1 test)", "Affected: 0 entry points and 2 functions"])
  const head: BaseInfo = { kind: "git", commit: "a1b2c3d4".padEnd(40, "0"), label: "HEAD", subject: "Add paging" }
  expect(baseLong({ ...head, why: "uncommitted" }, m)).toBe('Since HEAD (a1b2c3d "Add paging"), uncommitted changes')
  expect(baseLong({ ...head, label: "branch point of main", why: "branch-point" }, m)).toBe('Since the branch point of main (a1b2c3d "Add paging")')
  expect(baseLong({ ...head, label: "a1b2c3d Add paging", why: "last-commit" }, m)).toBe('Since a1b2c3d "Add paging": clean working tree, showing the last commit')
  expect([baseShort(head, m), baseShort({ ...head, label: "a1b2c3d Add paging" }, m), baseShort({ kind: "snapshot", id: "1-x", name: "before", savedAt: "" }, m),
    baseShort({ kind: "session", startedAt: "" }, m)]).toEqual(["HEAD", "a1b2c3d Add paging", "the snapshot before", "the start of the session"])
  const saved = new Date(2026, 11, 21, 14, 30).toISOString()
  expect([basePick(head, m), basePick({ ...head, label: "branch point of main" }, m), basePick({ ...head, label: "a1b2c3d Add paging" }, m),
    basePick({ kind: "snapshot", id: "1-x", name: "before", savedAt: saved }, m), basePick({ kind: "session", startedAt: saved }, m)]).toEqual([
    "HEAD (a1b2c3d)", "branch point of main (a1b2c3d)", "a1b2c3d Add paging", "snapshot before (2026-12-21 14:30)", "start of the session (2026-12-21 14:30)"])
  expect([m.changes.nothingToCompare(false), m.changes.nothingToCompare(true), m.changes.warning("x")]).toEqual([
    "Nothing to compare with: this folder is not in a git repository and has no snapshot.",
    "Nothing to compare with: the only commit has no parent and the working tree is clean.", "Warning: x"])
})

test("the names of nodes and findings", () => {
  expect(nodeTitle({ kind: "module", name: "<module>", file: "src/x.ts" }, m)).toBe("top-level code of src/x.ts")
  expect(nodeTitle({ kind: "method", name: "K.read", file: "src/x.ts" }, m)).toBe("K.read")
  const link = (from: string, to: string) => ({ from, to, line: 1 })
  const cycle = { kind: "cycle" as const, state: "new" as const, files: ["a.js", "b.js", "c.js"], newLinks: [],
    links: [link("a.js", "b.js"), link("b.js", "c.js"), link("c.js", "a.js"), link("b.js", "a.js")] }
  expect(cycleRing(cycle)).toEqual(["a.js", "b.js", "a.js"])
  const none = (certainty: "sure" | "unsure", reason: "local" | "exported" | "global" | "name-only" | "only-tests") =>
    findingLabel({ kind: "no-callers", state: "new", node: "a.js#f", certainty, reason }, m)
  expect([findingLabel(cycle, m), none("sure", "local"), none("unsure", "exported"), none("unsure", "global"), none("unsure", "name-only"), none("unsure", "only-tests"),
    findingLabel({ kind: "unimported-file", state: "new", file: "a.js" }, m), findingLabel({ kind: "missing-import", state: "new", file: "a.js", specifier: "./b" }, m)]).toEqual([
    "Import cycle", "No callers found", "Exported, no callers in this project", "Global function, no callers found", "Possibly called by name", "Only tests call it",
    "New file, nothing imports it", "Import of a missing file"])
  const layer = { kind: "layer" as const, state: "new" as const, fromLayer: "ui", toLayer: "db", from: "src/ui/list.ts", lines: [4], edges: [] }
  expect([layerDetail({ ...layer, to: "src/db/users.ts" }, m), layerDetail({ ...layer, package: "pg" }, m),
    layerDetail({ ...layer, to: "src/db/users.ts", lines: [], edges: [{ from: "src/ui/via.ts#f", to: "src/db/users.ts#g", line: 2 }] }, m)]).toEqual([
    "src/ui/list.ts:4 imports src/db/users.ts", "src/ui/list.ts:4 imports the package pg", "src/ui/via.ts:2 calls src/db/users.ts"])
  expect([earlierPlace({ status: "moved", id: "b.ts#price", before: "a.ts#price" }, "b.ts"),
    earlierPlace({ status: "moved", id: "k.ts#K.read", before: "k.ts#K.read~2" }, "k.ts"), m.changes.was("a.ts")]).toEqual(["a.ts", "k.ts#K.read~2", "was a.ts"])
})

test("no label calls a function dead or unused; 'possibly unused' is the one exception", () => {
  const source = readFileSync("src/i18n/en.ts", "utf8")
  expect(source).not.toMatch(/\bdead\b/i)
  expect(source.split("\n").filter((line) => /unused/i.test(line)).every((line) => /Possibly unused/.test(line))).toBe(true)
})
