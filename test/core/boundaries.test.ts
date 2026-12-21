// test/core/boundaries.test.ts
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { SCHEMA_VERSION } from "../../src/core/model.js"

// \x28 is an opening parenthesis: this way both require("x") and import("x") are caught
const importsOf = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/(?:from|import|require)\s*\x28?\s*["']([^"']+)["']/g)].map((m) => m[1])
const tsFiles = (dir: string): string[] =>
  !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => join(e.parentPath ?? e.path, e.name))

test("schema version is 2", () => expect(SCHEMA_VERSION).toBe(2))

test("core/graph, core/changes, model and i18n do not import node or typescript", () => {
  const files = [...tsFiles("src/core/graph"), ...tsFiles("src/core/changes"), "src/core/model.ts", ...tsFiles("src/i18n")]
  for (const f of files) for (const i of importsOf(f)) expect(i, f).not.toMatch(/^(node:|typescript$|fs$|path$|child_process$)/)
})

test("core does not import cli, server or web", () => {
  for (const f of tsFiles("src/core")) for (const i of importsOf(f)) expect(i, f).not.toMatch(/(^|\/)(cli|server|web)\//)
})

test("web imports only the part of the tool that runs in a browser", () => {
  for (const f of tsFiles("web/src")) for (const i of importsOf(f)) {
    if (!i.includes("/src/")) continue                           // a package or a file of the web app itself
    expect(i, f).toMatch(/\/src\/(core\/graph\/|core\/changes\/|core\/model\.js$|i18n\/)/)
  }
})
