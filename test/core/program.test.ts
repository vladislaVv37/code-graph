import ts from "typescript"
import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { createProgramBundle } from "../../src/core/indexer/program.js"
import { readProjectConfig } from "../../src/core/indexer/projectConfig.js"
import { scanProject } from "../../src/core/indexer/scan.js"
import { diskView } from "../../src/core/view/disk.js"
import { tree } from "./helpers/tree.js"

const bundleOf = (files: Record<string, string>) => {
  const view = diskView(tree(files))
  return createProgramBundle(view, scanProject(view, readProjectConfig(view)).files)
}
test("defaults without a config", () => {
  const o = bundleOf({ "a.js": "export const a = 1\n" }).program.getCompilerOptions()
  expect(o).toMatchObject({ allowJs: true, noEmit: true, skipLibCheck: true,
    module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler })
})
test("odd tsconfig does not break indexing and keeps paths", () => {
  const b = bundleOf({
    "tsconfig.json": '{ "extends": "@nonexistent/base", "compilerOptions": { "paths": { "@/*": ["src/*"] }, "unknownFutureOption": true } }',
    "src/a.ts": "export const a = 1\n",
  })
  expect(b.program.getCompilerOptions().paths).toEqual({ "@/*": ["src/*"] })
  expect(b.sourceFile("src/a.ts").fileName).toMatch(/src\/a\.ts$/)
})
const toolDefaults = {
  target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve,
  moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve,
}
test("a solution-style root config gets the tool's settings for what it leaves unset", () => {
  const o = bundleOf({
    "tsconfig.json": '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
    "tsconfig.app.json": '{ "compilerOptions": { "target": "ES2017", "module": "commonjs" } }',
    "a.ts": "export const a = 1\n",
  }).program.getCompilerOptions()
  expect(o).toMatchObject(toolDefaults)
})
test("a config with only paths keeps them and gets the tool's settings for the rest", () => {
  const o = bundleOf({
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
    "src/a.ts": "export const a = 1\n",
  }).program.getCompilerOptions()
  expect(o).toMatchObject({ ...toolDefaults, paths: { "@/*": ["src/*"] } })
})
test("what the config sets wins over the tool's settings", () => {
  const set = bundleOf({
    "tsconfig.json": '{ "compilerOptions": { "target": "ES2017", "module": "commonjs", "jsx": "react" } }',
    "a.ts": "export const a = 1\n",
  }).program.getCompilerOptions()
  expect(set).toMatchObject({ target: ts.ScriptTarget.ES2017, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React })
  expect(set.moduleResolution).toBeUndefined()
  const lib = bundleOf({ "tsconfig.json": '{ "compilerOptions": { "lib": ["ES5"] } }', "a.ts": "export const a = 1\n" })
    .program.getCompilerOptions()
  expect(lib.target).toBeUndefined()
})
test("types: the tool's empty list only without a config file; a config that cannot be parsed is ignored", () => {
  const files = { "a.ts": "export const a = 1\n" }
  const none = bundleOf(files).program.getCompilerOptions()
  expect(none.types).toEqual([])
  expect(bundleOf({ ...files, "tsconfig.json": "{}" }).program.getCompilerOptions().types).toBeUndefined()
  const broken = bundleOf({ ...files, "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } }' })
  expect(broken.program.getCompilerOptions()).toEqual(none)
  expect(bundleOf({ ...files, "tsconfig.json": "this is not json" }).program.getCompilerOptions()).toEqual(none)
})
test("jsconfig is used when there is no tsconfig", () =>
  expect(bundleOf({ "jsconfig.json": '{ "compilerOptions": { "baseUrl": "." } }', "a.js": "" }).program.getCompilerOptions().baseUrl).toBeDefined())
test("a range error unrelated to stack depth is not reported as a long import chain", () => {
  const view = diskView(tree({ "a.ts": 'import "./missing"\n' }))
  const files = scanProject(view, readProjectConfig(view)).files
  const error = new RangeError("Invalid string length")
  let failed = false
  const fileExists = (path: string) => {
    if (!failed && path.endsWith("/missing.ts")) {
      failed = true
      throw error
    }
    return view.fileExists(path)
  }
  expect(() => createProgramBundle({ ...view, fileExists }, files)).toThrow(error)
})
test("a chain of imports too deep for the loader gives an error that names where it starts", { timeout: 120_000 }, () => {
  const pad = (i: number) => String(i).padStart(4, "0")
  const files: Record<string, string> = { "a.ts": "export const first = 1\n" }      // the first file of the project, no part of the chain
  for (let i = 0; i < 1500; i++) files[`lib/f${pad(i)}.ts`] = i === 1499 ? "export const end = 1\n" : `import "./f${pad(i + 1)}"\n`
  const root = tree(files)
  let message = ""
  try {
    indexProject(root)
  } catch (error) {
    message = (error as Error).message
  }
  // a platform with a deeper stack may load 1 500 files; what may never come out is the raw overflow
  expect(message).not.toMatch(/Maximum call stack/)
  if (message !== "") {
    // the walk names the start of the chain, not the first file of the project
    expect(message).toBe("The import chain that starts at lib/f0000.ts is too deep for the TypeScript loader: more than about 1,000 files, each importing the next. Shorten the chain or leave a part of it out with --ignore.")
  }
})
