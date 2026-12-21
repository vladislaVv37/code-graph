import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Writable } from "node:stream"
import { expect, test } from "vitest"
import { handleOutputErrors, runCli } from "../../src/cli/main.js"
import { tree } from "../core/helpers/tree.js"

async function run(cwd: string, ...args: string[]) {
  const out: string[] = [], err: string[] = [], progress: string[] = []
  const stop = new AbortController()
  const code = await runCli(args, {
    cwd, signal: stop.signal, stdout(t) { out.push(t); stop.abort() }, stderr(t) { err.push(t) },
    progress(t) { progress.push(t) },
  })
  return { out: out.join("\n"), err: err.join("\n"), progress, code }
}

test("help aliases, package version and a likely typo work without indexing", async () => {
  const root = tree({})
  for (const help of ["-h", "help", "--help"]) expect(await run(root, help)).toMatchObject({code: 0, out: expect.stringContaining("Usage:")})
  const { version } = JSON.parse(readFileSync("package.json", "utf8"))
  expect(await run(root, "--version")).toMatchObject({ code: 0, out: version })
  expect(await run(root, "indxe")).toMatchObject({ code: 1, err: expect.stringMatching(/indxe.*index/) })
})

test("flags must belong to the chosen operation", async () => {
  const root = tree({ "lib.js": "function tax(){}" })
  for (const args of [["index","--no-unsure"], ["blast","tax","--out","x.json"], ["diff","--port","0"],
    ["snapshot","--list","--ignore","src/**"], ["serve","--json","--no-open","--port","0"]]) {
    const r = await run(root, ...args)
    expect(r.code, args.join(" ")).toBe(1)
    expect(r.err).toContain("Invalid arguments")
    expect(r.progress).toEqual([])
  }
  expect(existsSync(join(root,"x.json"))).toBe(false)
})

test("two similarly named routes in a blast have stable locations, including inexact queries", async () => {
  const root = tree({
    "util.js": "export function useResult(){}",
    "a.js": "import {useResult} from './util'\napp.get('/same',()=>{useResult()})",
    "b.js": "import {useResult} from './util'\napp.get('/same',()=>{useResult()})",
  })
  const report = await run(root, "blast", "USERES")
  expect(report.code).toBe(0)
  expect(report.out).toMatch(/route\s+GET \/same.*a\.js:2/)
  expect(report.out).toMatch(/route\s+GET \/same.*b\.js:2/)
  expect((await run(root, "blast","util.js")).code).toBe(0)
  expect((await run(root,"blast","uReSuLt","--json")).err).toContain("useResult")
})

test("warnings are actionable and do not corrupt JSON", async () => {
  const root = tree({
    "lib.js": "export function read(x,k){x[k]()}\nconst s=(()=>({run(){}}))()\ns.run()",
    "view.astro": "---\n---",
    "broken.ts": "const a = ;",
    "imports.ts": "// Missing twice\nimport './gone'\nimport './gone'",
  })
  const r = await run(root, "index")
  expect(r.out).toMatch(/view\.astro.*unsupported/)
  expect(r.out).toMatch(/broken\.ts:1:\d+.*TS1109/)
  expect(r.out).toContain("Graph may be incomplete. Syntax errors (1)")
  expect(r.out).toContain("imports.ts:2: ./gone")
  expect(r.out).not.toContain("imports.ts:3: ./gone")
  expect(r.out).toMatch(/lib\.js:1/)
  expect(r.out).toMatch(/lib\.js:3/)
  const j = await run(root, "index", "--json", "--ignore", "ghost/**")
  expect(JSON.parse(j.out).stats.syntaxErrors).toHaveLength(1)
  expect(j.err).toContain("ghost/**")
  const blast = await run(root,"blast","read")
  expect(blast.out).toContain("view.astro")
  expect(blast.out).toContain("broken.ts:1:")
})

test("module reports distinguish imports from real readers and show the source name of a handler", async () => {
  const root = tree({
    "data.ts": "export const limit = 9",
    "reader.ts": "import {limit} from './data'\napp.get('/list', function listUsers(){ return limit })",
    "types.ts": "import type {limit} from './data'\nexport type Max = typeof limit",
    "unused.ts": "import {limit} from './data'",
  })
  const report = await run(root, "blast", "data.ts#<module>")
  expect(report.out).toContain("Direct import sites (3)")
  expect(report.out).toContain("types.ts:1 → data.ts (type only)")
  expect(report.out).toContain("listUsers (<GET /list>) (reads data)")
  const json = JSON.parse((await run(root, "blast", "data.ts", "--json")).out)
  expect(json.importers).toHaveLength(3)
  expect(json.blast.upstream.map((n: { id: string }) => n.id)).toEqual(["reader.ts#<GET /list>"])
  expect((await run(root, "blast", "listUsers")).out).toContain("listUsers (<GET /list>)")
})

test("serve reports indexing progress separately from the ready line", async () => {
  const other = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`assets/lib${i}.js`, ""]))
  const r = await run(tree({ "main.ts": "run()", ...other }), "serve", "--no-open", "--no-changes", "--port", "0")
  expect(r.out).toMatch(/^Code Graph is running at http:/)
  expect(r.progress[0]).toMatch(/Scanning/)
  expect(r.progress[1]).toMatch(/61 source files.*assets\/ \(60\).*--ignore/)
  expect(r.progress[2]).toMatch(/Loading/)
  expect(r.progress.at(-1)).toMatch(/links/)
})

test("a downstream reader may close stdout early; other stream failures propagate", () => {
  const stream = new Writable()
  const abort = new AbortController()
  handleOutputErrors(stream, abort)
  expect(() => stream.emit("error", Object.assign(new Error("failure"), { code: "EIO" }))).toThrow("failure")
  expect(abort.signal.aborted).toBe(false)
  stream.emit("error", Object.assign(new Error("closed"), { code: "EPIPE" }))
  expect(abort.signal.aborted).toBe(true)
})
