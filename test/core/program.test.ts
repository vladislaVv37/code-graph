import ts from "typescript"
import { expect, test } from "vitest"
import { createProgramBundle } from "../../src/core/indexer/program.js"
import { readProjectConfig } from "../../src/core/indexer/projectConfig.js"
import { scanProject } from "../../src/core/indexer/scan.js"
import { tree } from "./helpers/tree.js"

const bundleOf = (files: Record<string, string>) => {
  const r = tree(files)
  return createProgramBundle(r, scanProject(r, readProjectConfig(r)).files)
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
