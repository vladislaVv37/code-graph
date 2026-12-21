import { readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"
import { expect, test } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { createProgramBundle } from "../../src/core/indexer/program.js"
import { readProjectConfig } from "../../src/core/indexer/projectConfig.js"
import { scanProject } from "../../src/core/indexer/scan.js"
import type { Graph } from "../../src/core/model.js"
import { readNodeSource } from "../../src/core/source.js"
import { decodeText, diskView, viewKey } from "../../src/core/view/disk.js"
import { overlayView } from "../../src/core/view/overlay.js"
import type { ProjectView } from "../../src/core/view/types.js"
import { overlayBack } from "./helpers/overlay.js"
import { tree } from "./helpers/tree.js"

const strip = (g: Graph) => ({ ...g, generatedAt: "", root: "", stats: { ...g.stats, durationMs: 0 } })

test("the overlay shows the earlier text of a changed file, a deleted file and no added file", () => {
  const after = { "a.ts": "export const a = 2\n", "new/b.ts": "export const b = 1\n" }
  const before = { "a.ts": "export const a = 1\n", "old/c.ts": "export const c = 1\n" }
  const root = tree(after)
  const view = overlayView(diskView(root), overlayBack(root, before, after))
  const at = (p: string) => `${view.root}/${p}`
  expect(view.readFile(at("a.ts"))?.toString()).toBe("export const a = 1\n")
  expect([view.fileExists(at("old/c.ts")), view.dirExists(at("old")), view.fileExists(at("new/b.ts"))]).toEqual([true, true, false])
  expect(view.readDir(view.root)?.map((e) => `${e.kind}:${e.name}`).sort()).toEqual(["dir:new", "dir:old", "file:a.ts"])
  expect(view.readDir(at("new"))).toEqual([])
  expect(view.touched()).toEqual([at("a.ts"), at("old/c.ts"), at("new/b.ts")])
})

// only where names are not case-sensitive is a rename by case one path that is both absent and earlier
test.runIf(viewKey("A") === viewKey("a"))("a file renamed by case only is the earlier file, under its earlier name", () => {
  const before = { "a.ts": "export function a() { return 1 }\n" }
  const after = { "A.ts": before["a.ts"] }
  const root = tree(after)
  const view = overlayView(diskView(root), overlayBack(root, before, after))
  expect(view.readDir(view.root)?.map((e) => `${e.kind}:${e.name}`)).toEqual(["file:a.ts"])
  const earlier = indexProject(root, { view })
  expect(earlier.nodes.map((n) => n.id)).toEqual(["a.ts#<module>", "a.ts#a"])
  expect(strip(earlier)).toEqual(strip(indexProject(tree(before))))
})

// git does not know of a rename on the disk alone: it reports the edited file under its old spelling, and nothing absent
test.runIf(viewKey("A") === viewKey("a"))("a rename by case that git does not know of keeps the spelling of the disk", () => {
  const now = { "A.ts": "export function a() { return 2 }\n", "Lib/y.ts": "export function y() { return 2 }\n", "Lib/z.ts": "export function z() {}\n" }
  const then = { ...now, "A.ts": "export function a() { return 1 }\n", "Lib/y.ts": "export function y() { return 1 }\n" }
  const root = tree(now)
  const at = (p: string) => `${diskView(root).root}/${p}`
  const view = overlayView(diskView(root), {
    earlier: new Map([[at("a.ts"), Buffer.from(then["A.ts"])], [at("lib/y.ts"), Buffer.from(then["Lib/y.ts"])]]),
    absent: new Set(),
  })
  const listing = (p: string) => view.readDir(p)?.map((e) => `${e.kind}:${e.name}`).sort()
  expect(listing(view.root)).toEqual(["dir:Lib", "file:A.ts"])
  expect(listing(at("Lib"))).toEqual(["file:y.ts", "file:z.ts"])
  expect(view.readFile(at("A.ts"))?.toString()).toBe(then["A.ts"])
  expect(strip(indexProject(root, { view }))).toEqual(strip(indexProject(tree(then))))
})

test.runIf(viewKey("A") === viewKey("a"))("a recorded case rename of a directory keeps the earlier spelling of each path component", () => {
  const before = { "lib/Tools/get.ts": "export function get() {}\n", "lib/a.ts": "export const a = 1\n" }
  const after = { "Lib/tools/get.ts": before["lib/Tools/get.ts"], "Lib/a.ts": before["lib/a.ts"] }
  const root = tree(after)
  const view = overlayView(diskView(root), overlayBack(root, before, after))
  expect(indexProject(root, { view }).files.map(f => f.path)).toEqual(["lib/Tools/get.ts", "lib/a.ts"])
})

test("a link that replaced an earlier directory contributes no files to that directory", () => {
  const root = tree({ "main.ts": "export const a = 1\n" })
  const target = tree({ "extra.ts": "export const b = 2\n", "nested/new.ts": "export const c = 3\n" })
  symlinkSync(target, join(root, "lib"), "junction")
  const view = overlayView(diskView(root), overlayBack(root, { "lib/old.ts": "export const d = 4\n" }, {}))
  const extra = join(root, "lib/extra.ts")
  expect(view.fileExists(extra)).toBe(false)
  expect(view.fileSize(extra)).toBeUndefined()
  expect(view.readFile(extra)).toBeUndefined()
  expect(view.dirExists(join(root, "lib/nested"))).toBe(false)
  expect(view.readDir(join(root, "lib/nested"))).toBeUndefined()
  expect(view.readDir(join(root, "lib"))).toEqual([{ kind: "file", name: "old.ts" }])
  expect(indexProject(root, { view }).files.map(f => f.path)).toEqual(["lib/old.ts", "main.ts"])
})

test("a folder of one state stands where a file of the same name stands in the other", () => {
  const main = 'import { y } from "./lib/y"\ny()\n'
  const folderThen = { "lib/y.ts": "export function y() {}\n", "main.ts": main }
  const fileThen = { lib: "a file without an extension\n", "main.ts": main }
  // earlier a folder, now a file
  let root = tree(fileThen)
  let view = overlayView(diskView(root), overlayBack(root, folderThen, fileThen))
  expect([view.fileExists(`${view.root}/lib`), view.dirExists(`${view.root}/lib`)]).toEqual([false, true])
  expect(view.readDir(`${view.root}/lib`)).toEqual([{ name: "y.ts", kind: "file" }])
  expect(strip(indexProject(root, { view }))).toEqual(strip(indexProject(tree(folderThen))))
  // earlier a file, now a folder
  root = tree(folderThen)
  view = overlayView(diskView(root), overlayBack(root, fileThen, folderThen))
  expect([view.fileExists(`${view.root}/lib`), view.dirExists(`${view.root}/lib`), view.readDir(`${view.root}/lib`)]).toEqual([true, false, undefined])
  expect(strip(indexProject(root, { view }))).toEqual(strip(indexProject(tree(fileThen))))
})

test("the type packages under typeRoots are listed through the view", () => {
  const after = { "tsconfig.json": '{ "compilerOptions": { "typeRoots": ["./types"] } }', "a.ts": "hook()\n" }
  const before = { ...after, "types/env/index.d.ts": "declare function hook(): void\n" }
  const typeFiles = (view: ProjectView) => {
    const bundle = createProgramBundle(view, scanProject(view, readProjectConfig(view)).files)
    return bundle.program.getSourceFiles().map((sf) => sf.fileName.slice(view.root.length + 1)).filter((p) => p.startsWith("types/"))
  }
  expect(typeFiles(diskView(tree(before)))).toEqual(["types/env/index.d.ts"])
  const root = tree(after)
  expect(typeFiles(overlayView(diskView(root), overlayBack(root, before, after)))).toEqual(["types/env/index.d.ts"])
})

test("a type package that is a link to a folder is listed, as the compiler lists it", () => {
  const root = tree({
    "tsconfig.json": '{ "compilerOptions": { "typeRoots": ["./types"] } }', "a.ts": "hook()\n",
    "vendor/env/index.d.ts": "declare function hook(): void\n", "types/.keep": "",
  })
  // a junction needs no extra right on Windows; elsewhere the type is ignored and a plain link is made
  symlinkSync(join(root, "vendor/env"), join(root, "types/env"), "junction")
  const view = diskView(root)
  const bundle = createProgramBundle(view, scanProject(view, readProjectConfig(view)).files)
  expect(ts.sys.getDirectories(`${view.root}/types`)).toEqual(["env"])
  expect(bundle.program.getSourceFiles().map((sf) => sf.fileName).filter((f) => f.startsWith(view.root) && f.endsWith(".d.ts")))
    .toEqual([`${view.root}/vendor/env/index.d.ts`])
})

const typeProject = { "tsconfig.json": '{ "compilerOptions": { "typeRoots": ["./types"] } }', "a.ts": "hook()\n" }
const olderType = "declare function hook(): number\n"
const currentType = "declare function hook(): string\n"

function hookType(view: ProjectView) {
  const { program, checker, sourceFile } = createProgramBundle(view, scanProject(view, readProjectConfig(view)).files)
  const [call] = sourceFile("a.ts").statements
  if (!ts.isExpressionStatement(call)) throw new Error("Expected a call to hook")
  const files = program.getSourceFiles().filter(f => f.fileName.endsWith("/env/index.d.ts")).map(f => f.fileName)
  return { files, type: checker.typeToString(checker.getTypeAtLocation(call.expression)) }
}

test("a project reached through a link keeps the earlier type, including through a linked package", () => {
  const file = "vendor/env/index.d.ts"
  const target = tree({ ...typeProject, [file]: currentType, "types/.keep": "" })
  symlinkSync(join(target, "vendor/env"), join(target, "types/env"), "junction")
  const root = join(tree({}), "project")
  symlinkSync(target, root, "junction")
  const disk = diskView(root)
  const earlier = overlayView(disk, overlayBack(root, { [file]: olderType }, { [file]: currentType }))
  expect(hookType(earlier)).toEqual({ files: [`${disk.root}/${file}`], type: "number" })
  expect(hookType(disk)).toEqual({ files: [`${disk.root}/${file}`], type: "string" })
})

test("a link replacing a type package cannot redirect the compiler away from its earlier contents", () => {
  const root = tree({ ...typeProject, "types/.keep": "" })
  const target = tree({ "env/index.d.ts": currentType })
  symlinkSync(join(target, "env"), join(root, "types/env"), "junction")
  const disk = diskView(root)
  const file = "types/env/index.d.ts"
  const earlier = overlayView(disk, overlayBack(root, { [file]: olderType }, {}))
  expect(hookType(earlier)).toEqual({ files: [`${disk.root}/${file}`], type: "number" })
  expect(hookType(disk).type).toBe("string")
})

test("the earlier state indexed through an overlay is the graph of the earlier tree", () => {
  const before = {
    "package.json": '{ "type": "module", "scripts": { "start": "node src/main.js" } }',
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] }, "allowJs": true } }',
    ".gitignore": "gen/\n",
    "codegraph.config.json": '{ "entryPoints": [{ "file": "src/job.ts", "function": "run" }] }',
    "src/main.js": 'import { run } from "@/job"\nrun()\n',
    "src/job.ts": 'import { helper } from "./lib/helper"\nexport function run() { return helper() }\n',
    "src/lib/helper.ts": "export function helper() { return 1 }\n",
    "src/gone/old.ts": "export function old() {}\n",
    "gen/out.ts": "export function generated() {}\n",
  }
  const after = {
    ...before,
    "package.json": '{ "type": "module" }',
    "tsconfig.json": '{ "compilerOptions": { "allowJs": true } }',
    ".gitignore": "",
    "codegraph.config.json": "{}",
    "src/job.ts": 'import { helper } from "./lib/helper"\nimport { added } from "./added"\nexport function run() { return helper() + added() }\n',
    "src/added.ts": "export function added() { return 2 }\n",
  }
  delete (after as Record<string, string>)["src/gone/old.ts"]
  const root = tree(after)
  const earlier = indexProject(root, { view: overlayView(diskView(root), overlayBack(root, before, after)) })
  const real = indexProject(tree(before))
  expect(strip(earlier)).toEqual(strip(real))
  expect(earlier.nodes.map((n) => n.id)).toContain("src/gone/old.ts#old")
  expect(earlier.nodes.map((n) => n.id)).not.toContain("gen/out.ts#generated")       // the earlier .gitignore applies
  expect(earlier.entryPoints.map((e) => e.kind).sort()).toEqual(["custom", "script"])
})

test("whether a relative import names a file is asked of the view", () => {
  const after = { "a.ts": 'import "./style.css"\nexport const a = 1\n', "style.css": "" }
  const before = { "a.ts": after["a.ts"] }
  const root = tree(after)
  expect(indexProject(root).stats.unresolvedImports).toEqual([])
  const earlier = indexProject(root, { view: overlayView(diskView(root), overlayBack(root, before, after)) })
  expect(earlier.stats.unresolvedImports).toEqual([{ file: "a.ts", specifier: "./style.css", line: 1 }])
})

test("a file with a byte order mark and a UTF-16 config read the same through the view as from disk", () => {
  const root = tree({
    "src/a.ts": `${String.fromCharCode(0xfeff)}import { b } from "@/b"\nexport function a() { return b() }\n`,
    "src/b.ts": "export function b() { return 1 }\n",
  })
  const config = '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }'
  writeFileSync(join(root, "tsconfig.json"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(config, "utf16le")]))
  const at = (p: string) => `${diskView(root).root}/${p}`
  const fromDisk = indexProject(root)
  // the alias resolves only when the UTF-16 config was decoded
  expect(fromDisk.imports).toContainEqual({ from: "src/a.ts", to: "src/b.ts", line: 1 })
  const passThrough = overlayView(diskView(root), { earlier: new Map(), absent: new Set() })
  // the same bytes, given by the overlay instead of the disk
  const held = overlayView(diskView(root), {
    earlier: new Map<string, Buffer | (() => Buffer | undefined)>([
      [at("src/a.ts"), readFileSync(at("src/a.ts"))],
      [at("tsconfig.json"), () => readFileSync(at("tsconfig.json"))],
    ]),
    absent: new Set(),
  })
  for (const view of [passThrough, held]) {
    expect(strip(indexProject(root, { view }))).toEqual(strip(fromDisk))
    const bundle = createProgramBundle(view, scanProject(view, readProjectConfig(view)).files)
    expect(bundle.sourceFile("src/a.ts").text).toBe(ts.sys.readFile(at("src/a.ts")))
    expect(bundle.program.getCompilerOptions().paths).toEqual({ "@/*": ["src/*"] })
  }
})

test("decodeText gives the text the compiler reads, and leaves the bytes as they are", () => {
  const root = tree({})
  const samples = [
    Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0a]),                 // UTF-8 with a byte order mark
    Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x0a, 0x00]),           // UTF-16 LE
    Buffer.from([0xfe, 0xff, 0x00, 0x61, 0x00, 0x0a, 0x00]),     // UTF-16 BE, an odd byte at the end
    Buffer.from("кириллица\n"),
  ]
  samples.forEach((bytes, i) => {
    const file = join(root, `${i}.txt`)
    writeFileSync(file, bytes)
    const copy = Buffer.from(bytes)
    expect(decodeText(bytes)).toBe(ts.sys.readFile(file))
    expect(bytes).toEqual(copy)
  })
})

test("a thunk of the overlay runs once, and a thunk that gives nothing reads as an absent file", () => {
  const root = tree({ "a.ts": "export const a = 2\n" })
  const at = (p: string) => `${diskView(root).root}/${p}`
  let runs = 0
  const view = overlayView(diskView(root), {
    earlier: new Map([
      [at("a.ts"), () => { runs++; return undefined }],
      [at("b.ts"), () => { runs++; return Buffer.from("export const b = 1\n") }],
    ]),
    absent: new Set(),
  })
  expect([view.fileExists(at("a.ts")), view.readFile(at("a.ts")), view.fileSize(at("a.ts"))]).toEqual([false, undefined, undefined])
  expect([view.fileSize(at("b.ts")), view.readFile(at("b.ts").replace(/\//g, "\\"))?.toString()]).toEqual([19, "export const b = 1\n"])
  expect(runs).toBe(2)
})

test("the code of a node is read from the view it was indexed with", () => {
  const after = { "src/a.ts": "export function a() {}\n" }
  const before = { ...after, "src/gone/old.ts": "// the earlier file\nexport function old() {}\n" }
  const root = tree(after)
  const view = overlayView(diskView(root), overlayBack(root, before, after))
  const earlierGraph = indexProject(root, { view })
  expect(readNodeSource(earlierGraph, root, "src/gone/old.ts#old", view)).toMatchObject({ code: "export function old() {}", stale: false })
  // the disk has no such file
  expect(readNodeSource(earlierGraph, root, "src/gone/old.ts#old")).toMatchObject({ code: "", stale: true })
})
