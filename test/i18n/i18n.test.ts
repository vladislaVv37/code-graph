import { expect, test } from "vitest"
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
