import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { readNodeSource } from "../../src/core/source.js"
import { tree } from "./helpers/tree.js"

const SRC = "function a() {\n  return 1\n}\nfunction b() {}\n"
test("returns the node code; detects a changed, shortened and deleted file", () => {
  const root = tree({ "папка с пробелом/x.js": SRC })
  const g = indexProject(root), id = "папка с пробелом/x.js#b", file = join(root, "папка с пробелом/x.js")
  expect(readNodeSource(g, root, id)).toEqual({ id, file: "папка с пробелом/x.js", startLine: 4, endLine: 4, code: "function b() {}", stale: false })
  writeFileSync(file, "// new line\n" + SRC)
  expect(readNodeSource(g, root, id)).toMatchObject({ stale: true, code: "}" })       // line 4 of the new file
  writeFileSync(file, "x\n")
  expect(readNodeSource(g, root, id)).toMatchObject({ stale: true, code: "" })
  rmSync(file)
  expect(readNodeSource(g, root, id)).toMatchObject({ stale: true, code: "" })
  expect(() => readNodeSource(g, root, "nope")).toThrow("Unknown node: nope")
})

test("code of a CRLF file has no carriage returns", () => {
  const root = tree({ "x.js": "function a() {\r\n  return 1\r\n}\r\n" })
  const g = indexProject(root)
  expect(readNodeSource(g, root, "x.js#a").code).toBe("function a() {\n  return 1\n}")
})
