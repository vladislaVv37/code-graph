import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { readProjectConfig } from "../../src/core/indexer/projectConfig.js"
import { scanProject } from "../../src/core/indexer/scan.js"
import { diskView } from "../../src/core/view/disk.js"
import { tree } from "./helpers/tree.js"

const root = () => diskView(tree({
  ".gitignore": "generated/\n",
  "codegraph.config.json": '{ "ignore": ["legacy/**"] }',
  "src/a.ts": "export const a = 1\n", "src/b.jsx": "export const b = 1\n", "src/c.cjs": "exports.c = 1\n",
  "src/types.d.ts": "export type T = 1\n", "src/app.vue": "<template/>\n", "src/vendor.min.js": "var v=1\n",
  "src/a.test.ts": "export {}\n", "tests/helper.js": "exports.h = 1\n",
  "node_modules/x/index.js": "exports.x = 1\n", "dist/out.js": "exports.o = 1\n",
  ".hidden/h.js": "exports.h = 1\n", "generated/g.js": "exports.g = 1\n", "legacy/old.js": "exports.o = 1\n",
}))

test("keeps source files, drops the rest, counts skipped", () => {
  const r = root(), s = scanProject(r, readProjectConfig(r))
  expect(s.files.map((f) => f.path)).toEqual(["src/a.test.ts", "src/a.ts", "src/b.jsx", "src/c.cjs", "tests/helper.js"])
  expect(s.skipped).toEqual([{ path: "src/app.vue", reason: "unsupported" }, { path: "src/vendor.min.js", reason: "minified" }])
  expect(s.files.map((f) => f.lang)).toEqual(["ts", "ts", "jsx", "js", "js"])
  expect(s.files.filter((f) => f.isTest).map((f) => f.path)).toEqual(["src/a.test.ts", "tests/helper.js"])
  expect(s.files[1]).toMatchObject({ lines: 1, hash: createHash("sha1").update("export const a = 1\n").digest("hex") })
})
test("extra ignore masks and custom test masks", () => {
  const r = root()
  expect(scanProject(r, readProjectConfig(r), ["src/c.cjs"]).files.map((f) => f.path)).not.toContain("src/c.cjs")
  const s = scanProject(r, { ignore: [], testFiles: ["**/*.jsx"], entryPoints: [] })
  expect(s.files.filter((f) => f.isTest).map((f) => f.path)).toEqual(["src/b.jsx"])
})
test("cyrillic names and spaces", () => {
  const r = diskView(tree({ "папка с пробелом/мой файл.js": "exports.a = 1\n" }))
  expect(scanProject(r, readProjectConfig(r)).files[0].path).toBe("папка с пробелом/мой файл.js")
})
test("file over 512 KB is skipped", () => {
  const r = diskView(tree({ "big.js": "//" + "x".repeat(600_000), "ok.js": "" }))
  expect(scanProject(r, readProjectConfig(r))).toMatchObject({ skipped: [{ path: "big.js", reason: "too-large" }], files: [{ path: "ok.js" }] })
})
test("a listed file that cannot be read has its own skip reason", () => {
  const view = diskView(tree({ "gone.ts": "", "kept.ts": "" }))
  const result = scanProject({ ...view, readFile: p => p.endsWith("/gone.ts") ? undefined : view.readFile(p) }, readProjectConfig(view))
  expect(result.skipped).toEqual([{ path: "gone.ts", reason: "unreadable" }])
  expect(result.files.map(f => f.path)).toEqual(["kept.ts"])
})
test("missing directory throws with the path, empty directory gives no files", () => {
  expect(() => scanProject(diskView("Z:/no/such/dir"), readProjectConfig(diskView(tree({}))))).toThrow("Z:/no/such/dir")
  const r = diskView(tree({}))
  expect(scanProject(r, readProjectConfig(r)).files).toEqual([])
})
test("broken config throws with the file name", () =>
  expect(() => readProjectConfig(diskView(tree({ "codegraph.config.json": "{ nope" })))).toThrow("codegraph.config.json"))

test("a config file that starts with a byte order mark is read", () => {
  const bom = String.fromCharCode(0xfeff)
  const r = diskView(tree({ "codegraph.config.json": `${bom}{ "ignore": ["legacy/**"] }`, "a.js": "exports.a = 1\n", "legacy/old.js": "exports.o = 1\n" }))
  expect(readProjectConfig(r).ignore).toEqual(["legacy/**"])
  expect(scanProject(r, readProjectConfig(r)).files.map((f) => f.path)).toEqual(["a.js"])
})

test("a file without an extension is not a source, whatever its name", () => {
  const code = "function f() { return 1 }\nf()\n"
  const r = diskView(tree({ "a.js": code, constructor: code, toString: code, valueOf: code, js: code, ts: code, ".ts": code }))
  expect(scanProject(r, readProjectConfig(r))).toEqual({ files: [expect.objectContaining({ path: "a.js" })], skipped: [] })
  expect(indexProject(r.root).files.map((f) => f.path)).toEqual(["a.js"])
})

test("folders named test and tests are test folders at any depth", () => {
  const file = "export {}\n"
  const r = diskView(tree({
    "test/a.js": file, "tests/b.js": file, "src/tests/backend/c.ts": file, "packages/core/test/d.ts": file,
    "src/contest/e.ts": file, "src/latest.ts": file, "src/testing/f.ts": file, "src/x.test.ts": file, "src/__tests__/g.ts": file,
  }))
  expect(scanProject(r, readProjectConfig(r)).files.filter((f) => f.isTest).map((f) => f.path)).toEqual([
    "packages/core/test/d.ts", "src/__tests__/g.ts", "src/tests/backend/c.ts", "src/x.test.ts", "test/a.js", "tests/b.js",
  ])
})
