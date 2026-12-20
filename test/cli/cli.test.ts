import { readFileSync } from "node:fs"
import net from "node:net"
import { join, resolve } from "node:path"
import { expect, onTestFinished, test, vi } from "vitest"
import { runCli } from "../../src/cli/main.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { Graph, GraphNode } from "../../src/core/model.js"
import { TWO_ROUTES } from "../core/helpers/projects.js"
import { tree } from "../core/helpers/tree.js"

const SHOP = "test/fixtures/shop"
const run = async (...argv: string[]) => {
  let out = "", err = ""
  const code = await runCli(argv, { stdout: (t) => (out += t + "\n"), stderr: (t) => (err += t + "\n"), cwd: process.cwd() })
  return { code, out, err }
}

test("blast prints the summary, entry points and callers", async () => {
  const { code, out } = await run("blast", "priceOf", SHOP)
  expect(code).toBe(0)
  expect(out.split("\n").slice(0, 4)).toEqual(["priceOf  src/price.js:3-5", "Affected: 3 entry points and 4 functions",
    "In test files: 1", "Uses: 2 functions"])
  expect(out).not.toContain("Not counted")
  expect(out).toMatch(/route\s+GET \/items/)
  expect(out).toMatch(/script\s+bin\/report\.js/)
  expect(out).toMatch(/script\s+server\.js/)
  expect(out).toMatch(/1\s+listItems\s+src\/items\.js:3/)
  expect(out).toMatch(/2\s+<module>\s+server\.js:1/)
})
test("unsure links and dropped calls are visible", async () => {
  expect((await run("blast", "hub.send", SHOP)).out).toContain("Affected: 0 entry points and 1 function (1 via unsure links)")
  expect((await run("blast", "hub.send", SHOP, "--no-unsure")).out).toContain("Affected: 0 entry points and 0 functions")
  expect((await run("blast", "hub.find", SHOP)).out).toContain("Not counted: 1 name-only call on untyped values")
})
test("json output is a BlastReport", async () => {
  const report = JSON.parse((await run("blast", "priceOf", SHOP, "--json")).out)
  expect(report.blast.summary).toMatchObject({ entryPoints: 3, functions: 4, tests: 1, uses: 2, notCounted: 0 })
  expect(report.nodes.map((n: GraphNode) => n.id)).toContain("src/util.js#round")
})
test("ambiguous and unknown queries exit with 2", async () => {
  const amb = await run("blast", "total", SHOP)
  expect(amb.code).toBe(2)
  expect(amb.out).toContain("src/cart.js#total")
  expect(amb.out).toContain("src/legacy.js#total")
  expect(amb.out.split("\n")).toEqual(expect.arrayContaining([
    "  src/cart.js#total    src/cart.js:2", "  src/legacy.js#total  src/legacy.js:1"]))
  expect((await run("blast", "nope", SHOP)).code).toBe(2)
})
test("index prints stats, --json prints the graph", async () => {
  const { code, out } = await run("index", SHOP)
  expect(code).toBe(0)
  expect(out).toMatch(/files\s+10/i)
  const g = JSON.parse((await run("index", SHOP, "--json")).out)
  expect(g.stats.entryPoints).toEqual({ route: 2, script: 2 })
  expect(g.nodes).toHaveLength(23)
})
test("there is no language flag", async () => {
  const res = await run("index", SHOP, "--lang", "ru")
  expect(res.code).toBe(1)
  expect(res.out).toBe("")
  expect(res.err).toMatch(/^Invalid arguments: .*--lang/)
})
test("--ignore removes files", async () => {
  const g = JSON.parse((await run("index", SHOP, "--json", "--ignore", "src/legacy.js", "--ignore", "test/**")).out)
  expect(g.files).toHaveLength(8)
})
test("missing and empty directories give a clear error", async () => {
  const missing = await run("index", "Z:/no/such/dir")
  expect(missing.code).toBe(1)
  expect(missing.err).toContain("Z:/no/such/dir")
  expect(missing.err).not.toMatch(/\n\s+at /)
  expect((await run("index", tree({}))).code).toBe(1)
})
test("directory errors are one line", async () => {
  expect((await run("index", "Z:/no/such/dir")).err).toBe("Directory not found: Z:/no/such/dir\n")
  const empty = tree({})
  const res = await run("index", empty)
  expect(res.code).toBe(1)
  expect(res.err).toBe(`No JavaScript or TypeScript files in ${empty}\n`)
})
test.runIf(process.platform === "win32")("a lowercase drive letter gives the same graph", () => {
  const abs = resolve(SHOP)
  const lower = abs[0].toLowerCase() + abs.slice(1), upper = abs[0].toUpperCase() + abs.slice(1)
  const pick = (g: Graph) => ({ files: g.files, nodes: g.nodes, edges: g.edges, entryPoints: g.entryPoints, unresolved: g.unresolved })
  expect(pick(indexProject(lower))).toEqual(pick(indexProject(upper)))
})

test("--out writes the graph and still prints the stats; a path that cannot be written is one line and code 1", async () => {
  const dir = tree({})
  const ok = await run("index", SHOP, "--out", join(dir, "g.json"))
  expect(ok.code).toBe(0)
  expect(ok.out).toMatch(/files\s+10/i)
  expect(JSON.parse(readFileSync(join(dir, "g.json"), "utf8")).nodes).toHaveLength(23)
  const bad = await run("index", SHOP, "--out", join(dir, "missing", "g.json"))
  expect(bad.code).toBe(1)
  expect(bad.err).toBe(`Cannot write file: ${join(dir, "missing", "g.json")}\n`)
})

test("--json keeps stdout for JSON: the candidates of an ambiguous query go to stderr", async () => {
  const amb = await run("blast", "total", SHOP, "--json")
  expect(amb.code).toBe(2)
  expect(amb.out).toBe("")
  expect(amb.err).toContain("src/cart.js#total")
  expect(amb.err).toContain("src/legacy.js#total")
})

test("a label shared by two routes lists both ids, each with its file and line, and exits with 2; under --json the list goes to stderr", async () => {
  const dir = tree(TWO_ROUTES)
  const list = ['The query "GET /users" matches several functions or entry points, be more specific:',
    "  route:GET /users    server.js:3", "  route:GET /users~2  server.js:4"]
  const plain = await run("blast", "GET /users", dir)
  expect(plain.code).toBe(2)
  expect(plain.out.split("\n")).toEqual(expect.arrayContaining(list))
  const json = await run("blast", "GET /users", dir, "--json")
  expect(json.code).toBe(2)
  expect(json.out).toBe("")
  expect(json.err.split("\n")).toEqual(expect.arrayContaining(list))
})

test("serve runs until its signal aborts", async () => {
  let out = ""
  const stop = new AbortController()
  const done = runCli(["serve", SHOP, "--no-open", "--port", "0"],
    { stdout: (t) => (out += t + "\n"), stderr: () => {}, cwd: process.cwd(), signal: stop.signal })
  await vi.waitFor(() => expect(out).toMatch(/http:\/\/127\.0\.0\.1:\d+/))
  const url = out.match(/http:\/\/127\.0\.0\.1:\d+/)![0]
  expect((await (await fetch(url + "/api/graph")).json()).files).toHaveLength(10)
  stop.abort()
  expect(await done).toBe(0)
  await expect(fetch(url + "/api/graph")).rejects.toThrow()        // the server is really closed
})
test("serve that cannot start names the port and the reason, exit code 1", async () => {
  const listen = vi.spyOn(net.Server.prototype, "listen").mockImplementationOnce(function (this: net.Server) {
    const error = Object.assign(new Error("listen EADDRNOTAVAIL: address not available 127.0.0.1:4519"), { code: "EADDRNOTAVAIL" })
    process.nextTick(() => this.emit("error", error))
    return this
  })
  onTestFinished(() => listen.mockRestore())
  const { code, out, err } = await run("serve", SHOP, "--no-open", "--port", "4519")
  expect(code).toBe(1)
  expect(out).toBe("")
  expect(err).toBe("Could not start the server on port 4519: listen EADDRNOTAVAIL: address not available 127.0.0.1:4519\n")
})
test("serve keeps the ignore masks when it indexes again", async () => {
  const root = tree({ "a.js": "function a() {}\n", "skip/b.js": "function b() {}\n" })
  let out = ""
  const stop = new AbortController()
  const done = runCli(["serve", root, "--no-open", "--port", "0", "--ignore", "skip/**"],
    { stdout: (t) => (out += t + "\n"), stderr: () => {}, cwd: process.cwd(), signal: stop.signal })
  await vi.waitFor(() => expect(out).toMatch(/http:\/\/127\.0\.0\.1:\d+/))
  const url = out.match(/http:\/\/127\.0\.0\.1:\d+/)![0]
  expect((await (await fetch(url + "/api/graph")).json()).files).toHaveLength(1)
  expect((await (await fetch(url + "/api/reindex", { method: "POST" })).json()).files).toHaveLength(1)
  stop.abort()
  expect(await done).toBe(0)
})
