import { expect, test } from "vitest"
import { baseName, pairNodes } from "../../src/core/changes/pair.js"
import { EMPTY_HASH } from "../../src/core/model.js"
import { makeGraph } from "./helpers/graph.js"

type Row = [id: string, hash: string, signature?: string]
const g = (rows: Row[], files: Record<string, string> = {}) => makeGraph({
  nodes: rows.map(([id]) => id), edges: [],
  node: Object.fromEntries(rows.map(([id, hash, signature]) => [id, { hash, ...(signature ? { signature } : {}) }])),
  files: Object.fromEntries(Object.entries(files).map(([path, hash]) => [path, { hash }])),
})
const how = (p: ReturnType<typeof pairNodes>) =>
  p.pairs.map((x) => `${x.before} > ${x.after} ${x.how}${x.changed ? " changed" : ""}${x.ambiguous ? " ambiguous" : ""}`)

test("baseName drops the tails the indexer adds, in every part of a nested name, and nothing else", () => {
  expect(["read", "read~2", "C.read~13", "a~b", "x~", "C.read~2.inner", "C.read~2.inner~3", "~2", "C.~2"].map(baseName))
    .toEqual(["read", "read", "C.read", "a~b", "x~", "C.read.inner", "C.read.inner", "~2", "C.~2"])
})

test("the same graph twice: every node pairs with itself", () => {
  const a = g([["a.ts#<module>", "m"], ["a.ts#f", "1"]])
  const p = pairNodes(a, a)
  expect(how(p)).toEqual(["a.ts#<module> > a.ts#<module> id", "a.ts#f > a.ts#f id"])
  expect([p.added, p.removed]).toEqual([[], []])
  expect(p.files.get("a.ts")).toBe("a.ts")
})

test("a unique name with another hash is the same function, changed", () => {
  expect(how(pairNodes(g([["a.ts#f", "1"]]), g([["a.ts#f", "2"]])))).toEqual(["a.ts#f > a.ts#f id changed"])
})

test("two same-named methods that swapped places pair by hash", () => {
  const before = g([["a.ts#C.read", "S", "static read()"], ["a.ts#C.read~2", "I", "read()"]])
  const after = g([["a.ts#C.read", "I", "read()"], ["a.ts#C.read~2", "S", "static read()"]])
  const p = pairNodes(before, after)
  expect(how(p)).toEqual(["a.ts#C.read~2 > a.ts#C.read hash", "a.ts#C.read > a.ts#C.read~2 hash"])
  expect(p.after("a.ts#C.read")?.after).toBe("a.ts#C.read~2")
  expect(p.before("a.ts#C.read")?.before).toBe("a.ts#C.read~2")
})

test("swapped and both edited: the signatures tell them apart", () => {
  const before = g([["a.ts#C.read", "S", "static read()"], ["a.ts#C.read~2", "I", "read()"]])
  const after = g([["a.ts#C.read", "I2", "read()"], ["a.ts#C.read~2", "S2", "static read()"]])
  expect(how(pairNodes(before, after))).toEqual([
    "a.ts#C.read~2 > a.ts#C.read signature changed", "a.ts#C.read > a.ts#C.read~2 signature changed"])
})

test("a getter and a setter that swapped and changed pair by signature", () => {
  const before = g([["a.ts#C.v", "G", "get v()"], ["a.ts#C.v~2", "T", "set v(x)"]])
  const after = g([["a.ts#C.v", "T2", "set v(x)"], ["a.ts#C.v~2", "G2", "get v()"]])
  expect(how(pairNodes(before, after))).toEqual([
    "a.ts#C.v~2 > a.ts#C.v signature changed", "a.ts#C.v > a.ts#C.v~2 signature changed"])
})

test("same name, same signature, both edited: paired by order and marked ambiguous", () => {
  const before = g([["a.ts#h", "1", "h(req, res)"], ["a.ts#h~2", "2", "h(req, res)"]])
  const after = g([["a.ts#h", "3", "h(req, res)"], ["a.ts#h~2", "4", "h(req, res)"]])
  expect(how(pairNodes(before, after))).toEqual([
    "a.ts#h > a.ts#h order changed ambiguous", "a.ts#h~2 > a.ts#h~2 order changed ambiguous"])
})

test("one of two edited, its parameters too: it is the only one left on each side", () => {
  const before = g([["a.ts#h", "1", "h(req, res)"], ["a.ts#h~2", "2", "h(req, res)"]])
  const after = g([["a.ts#h", "1", "h(req, res)"], ["a.ts#h~2", "9", "h(req, res, next)"]])
  expect(how(pairNodes(before, after))).toEqual(["a.ts#h > a.ts#h hash", "a.ts#h~2 > a.ts#h~2 single changed"])
})

test("when the same name and text occur twice the hash pass keeps file order", () => {
  const before = g([["a.ts#h", "A"], ["a.ts#h~2", "B"], ["a.ts#h~3", "A"]])
  const after = g([["a.ts#h", "A"], ["a.ts#h~2", "A"]])
  const p = pairNodes(before, after)
  expect(how(p)).toEqual(["a.ts#h > a.ts#h hash", "a.ts#h~3 > a.ts#h~2 hash"])
  expect(p.removed).toEqual(["a.ts#h~2"])
})

test("the first of two is removed: the survivor is found by hash", () => {
  const p = pairNodes(g([["a.ts#x", "1"], ["a.ts#x~2", "2"]]), g([["a.ts#x", "2"]]))
  expect(how(p)).toEqual(["a.ts#x~2 > a.ts#x hash"])
  expect(p.removed).toEqual(["a.ts#x"])
})

test("functions nested in two same-named methods follow their parents when the parents swap places", () => {
  const before = g([["a.ts#C.read", "S", "static read()"], ["a.ts#C.read.inner", "one"], ["a.ts#C.read~2", "I", "read()"], ["a.ts#C.read~2.inner", "two"]])
  const after = g([["a.ts#C.read", "I", "read()"], ["a.ts#C.read.inner", "two"], ["a.ts#C.read~2", "S", "static read()"], ["a.ts#C.read~2.inner", "one"]])
  expect(how(pairNodes(before, after))).toEqual([
    "a.ts#C.read~2 > a.ts#C.read hash", "a.ts#C.read~2.inner > a.ts#C.read.inner hash",
    "a.ts#C.read > a.ts#C.read~2 hash", "a.ts#C.read.inner > a.ts#C.read~2.inner hash"])
})

test("the first of two same-named functions is removed: the function nested in the survivor stays with it", () => {
  const before = g([["a.ts#x", "1"], ["a.ts#x.inner", "P"], ["a.ts#x~2", "2"], ["a.ts#x~2.inner", "Q"]])
  const after = g([["a.ts#x", "2"], ["a.ts#x.inner", "Q"]])
  const p = pairNodes(before, after)
  expect(how(p)).toEqual(["a.ts#x~2 > a.ts#x hash", "a.ts#x~2.inner > a.ts#x.inner hash"])
  expect(p.removed).toEqual(["a.ts#x", "a.ts#x.inner"])
})

test("a file moved whole is found next to an untouched file with the same content; two new files with it are not a move", () => {
  const rows = (path: string): Row[] => [[`${path}#<module>`, EMPTY_HASH], [`${path}#f`, "D"]]
  const before = g([...rows("keep.ts"), ...rows("old.ts")], { "keep.ts": "X", "old.ts": "X" })
  const after = g([...rows("keep.ts"), ...rows("new.ts")], { "keep.ts": "X", "new.ts": "X" })
  expect(pairNodes(before, after).files.get("old.ts")).toBe("new.ts")
  const twice = g([...rows("keep.ts"), ...rows("new.ts"), ...rows("copy.ts")], { "keep.ts": "X", "new.ts": "X", "copy.ts": "X" })
  expect(pairNodes(before, twice).files.has("old.ts")).toBe(false)
})

test("a function moved to another file without an edit pairs as moved", () => {
  const before = g([["a.ts#<module>", "m1"], ["a.ts#f", "F"], ["b.ts#<module>", "m2"]])
  const after = g([["a.ts#<module>", "m1"], ["b.ts#<module>", "m2"], ["b.ts#f", "F"]])
  const p = pairNodes(before, after)
  expect(how(p)).toContain("a.ts#f > b.ts#f moved")
  expect([p.added, p.removed]).toEqual([[], []])
})

test("moved and renamed is removed and added, never a wrong pair", () => {
  const before = g([["a.ts#<module>", "m1"], ["a.ts#one", "1"], ["a.ts#two", "2"], ["b.ts#<module>", "m2"]])
  const after = g([["a.ts#<module>", "m1"], ["b.ts#<module>", "m2"], ["b.ts#uno", "3"], ["b.ts#dos", "4"]])
  const p = pairNodes(before, after)
  expect(p.pairs.some((x) => x.how === "moved")).toBe(false)
  expect([p.added, p.removed]).toEqual([["b.ts#uno", "b.ts#dos"], ["a.ts#one", "a.ts#two"]])
})

test("two candidates with the same hash are not a move", () => {
  const before = g([["a.ts#<module>", "m1"], ["a.ts#f", "D"], ["c.ts#<module>", "m3"], ["c.ts#f", "D"], ["b.ts#<module>", "m2"]])
  const after = g([["a.ts#<module>", "m1"], ["c.ts#<module>", "m3"], ["b.ts#<module>", "m2"], ["b.ts#f", "D"]])
  const p = pairNodes(before, after)
  expect([p.added, p.removed]).toEqual([["b.ts#f"], ["a.ts#f", "c.ts#f"]])
})

test("a file moved whole pairs all its nodes by name, also the ones with equal text", () => {
  const before = g([["old.ts#<module>", EMPTY_HASH], ["old.ts#f", "D"], ["old.ts#g", "D"]], { "old.ts": "X" })
  const after = g([["new.ts#<module>", EMPTY_HASH], ["new.ts#f", "D"], ["new.ts#g", "D"]], { "new.ts": "X" })
  const p = pairNodes(before, after)
  expect(how(p)).toEqual(["old.ts#<module> > new.ts#<module> file", "old.ts#f > new.ts#f file", "old.ts#g > new.ts#g file"])
  expect(p.files.get("old.ts")).toBe("new.ts")
})

test("top-level code without text of its own is never paired by its hash", () => {
  const p = pairNodes(g([["gone.ts#<module>", EMPTY_HASH]], { "gone.ts": "A" }), g([["new.ts#<module>", EMPTY_HASH]], { "new.ts": "B" }))
  expect([p.pairs, p.added, p.removed]).toEqual([[], ["new.ts#<module>"], ["gone.ts#<module>"]])
})
