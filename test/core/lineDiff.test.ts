import { expect, test } from "vitest"
import { LINE_DIFF_LIMIT, lineDiff } from "../../src/core/changes/lineDiff.js"

const show = (a: string, b: string) => lineDiff(a, b)!.map((l) => `${{ same: " ", added: "+", removed: "-" }[l.kind]}${l.text}`)

test("equal texts are all 'same', numbered on both sides", () => {
  expect(lineDiff("a\nb\n", "a\nb\n")).toEqual([{ kind: "same", text: "a", before: 1, after: 1 }, { kind: "same", text: "b", before: 2, after: 2 }])
})
test("an edited line is a removed line and then an added one", () => {
  expect(show("function f() {\n  return 1\n}", "function f() {\n  return 2\n}")).toEqual([" function f() {", "-  return 1", "+  return 2", " }"])
  expect(lineDiff("a\nb", "a\nc")).toEqual([{ kind: "same", text: "a", before: 1, after: 1 }, { kind: "removed", text: "b", before: 2 }, { kind: "added", text: "c", after: 2 }])
})
test("lines added at the end and removed at the start; an empty side", () => {
  expect(show("a\nb", "a\nb\nc\nd")).toEqual([" a", " b", "+c", "+d"])
  expect(show("x\ny\na", "a")).toEqual(["-x", "-y", " a"])
  expect(show("", "a\nb")).toEqual(["+a", "+b"])
  expect(show("a", "")).toEqual(["-a"])
})
test("line ends do not count; spaces do", () => {
  expect(show("a\r\nb\r\n", "a\nb\n")).toEqual([" a", " b"])
  expect(show("a b", "a  b")).toEqual(["-a b", "+a  b"])
})
test("the fewest changed lines are found when a block moved", () => {
  expect(show("a\nb\nc\nd", "c\nd\na\nb").filter((l) => l[0] !== " ")).toHaveLength(4)
})
test("a text longer than the limit is not compared; one at the limit is, in under a second", () => {
  const lines = (n: number, mark: string) => Array.from({ length: n }, (_, i) => (i % 7 === 0 ? `${mark}${i}` : `line ${i}`)).join("\n")
  expect(lineDiff(lines(LINE_DIFF_LIMIT + 1, "a"), "x")).toBeNull()
  expect(lineDiff("x", lines(LINE_DIFF_LIMIT + 1, "a"))).toBeNull()
  const started = performance.now()
  expect(lineDiff(lines(LINE_DIFF_LIMIT, "a"), lines(LINE_DIFF_LIMIT, "b"))).not.toBeNull()
  expect(performance.now() - started).toBeLessThan(1000)
})

test("repeated and empty lines survive on both sides and replacements show removals first", () => {
  expect(show("\n\nx\ny\nb\nb\n", "\n\nz\nw\nb\nb\n")).toEqual([" ", " ", "-x", "-y", "+z", "+w", " b", " b"])
  expect(show("", "")).toEqual([])
  expect(show("a\n\n", "a\n")).toEqual([" a", "-"])
})
