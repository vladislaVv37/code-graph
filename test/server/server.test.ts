import http from "node:http"
import net from "node:net"
import { symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, onTestFinished, test, vi } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { DEFAULT_PORT, startServer } from "../../src/server/server.js"
import { tree } from "../core/helpers/tree.js"

const start = async (root: string, port = 0) => {
  let graph = indexProject(root)
  return startServer({ rootDir: root, graph, reindex: () => (graph = indexProject(root)), webDir: tree({ "index.html": "<html>ok</html>" }), port })
}
const rawGet = (port: number, path: string, host: string) => new Promise<number>((resolve) =>
  http.get({ host: "127.0.0.1", port, path, headers: { Host: host } }, (res) => { res.resume(); resolve(res.statusCode!) }))
const raw = (port: number, method: string, path: string, headers: Record<string, string>) =>
  new Promise<http.IncomingMessage>((resolve) =>
    http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => { res.resume(); resolve(res) }).end())

test("graph, source and static files", async () => {
  const s = await start("test/fixtures/shop")
  expect(s.url).toBe(`http://127.0.0.1:${s.port}`)
  const g = await (await fetch(s.url + "/api/graph")).json()
  expect(g).toMatchObject({ schemaVersion: 1 })
  expect(g.files).toHaveLength(10)
  const res = await fetch(s.url + "/api/source?id=" + encodeURIComponent("src/price.js#priceOf"))
  expect(res.headers.get("access-control-allow-origin")).toBeNull()
  expect(await res.json()).toMatchObject({ startLine: 3, endLine: 5, stale: false, code: expect.stringContaining("function priceOf(item)") })
  expect(await (await fetch(s.url + "/")).text()).toContain("ok")
  await s.close()
})
test("errors are JSON with a status, never a crash", async () => {
  const s = await start("test/fixtures/shop")
  const unknown = await fetch(s.url + "/api/source?id=nope")
  expect(unknown.status).toBe(404)
  expect(await unknown.json()).toEqual({ error: "Unknown node: nope" })
  expect((await fetch(s.url + "/api/source")).status).toBe(400)
  expect((await fetch(s.url + "/api/nope")).status).toBe(404)
  expect((await fetch(s.url + "/api/reindex")).status).toBe(405)
  await s.close()
})
test("cyrillic path, changed file, reindex", async () => {
  const root = tree({ "папка с пробелом/x.js": "function привет() {}\n" })
  const s = await start(root), id = encodeURIComponent("папка с пробелом/x.js#привет")
  expect(await (await fetch(s.url + "/api/source?id=" + id)).json()).toMatchObject({ code: "function привет() {}", stale: false })
  writeFileSync(join(root, "папка с пробелом/x.js"), "// изменено\nfunction привет() {}\n")
  expect(await (await fetch(s.url + "/api/source?id=" + id)).json()).toMatchObject({ stale: true })
  writeFileSync(join(root, "y.js"), "function y() {}\n")
  expect((await (await fetch(s.url + "/api/reindex", { method: "POST" })).json()).files).toHaveLength(2)
  expect((await (await fetch(s.url + "/api/graph")).json()).files).toHaveLength(2)
  expect(await (await fetch(s.url + "/api/source?id=" + id)).json()).toMatchObject({ stale: false, startLine: 2 })
  await s.close()
})
test("foreign Host header and path traversal are rejected", async () => {
  const s = await start("test/fixtures/shop")
  expect(await rawGet(s.port, "/api/graph", "evil.example")).toBe(403)
  expect(await rawGet(s.port, "/api/graph", `localhost:${s.port}`)).toBe(200)
  expect([403, 404]).toContain(await rawGet(s.port, "/../package.json", `127.0.0.1:${s.port}`))
  expect([403, 404]).toContain(await rawGet(s.port, "/%2e%2e/%2e%2e/package.json", `127.0.0.1:${s.port}`))
  await s.close()
})
test("a busy port falls back to a free one", async () => {
  const a = await start("test/fixtures/shop"), b = await start("test/fixtures/shop", a.port)
  expect(b.port).not.toBe(a.port)
  await a.close(); await b.close()
})

/** The next `listen` of any server fails with this system error code instead of listening. */
const failNextListen = (code: string) => {
  const spy = vi.spyOn(net.Server.prototype, "listen").mockImplementationOnce(function (this: net.Server, port: unknown) {
    const error = Object.assign(new Error(`listen ${code}: simulated 127.0.0.1:${String(port)}`), { code })
    process.nextTick(() => this.emit("error", error))
    return this
  })
  onTestFinished(() => spy.mockRestore())
  return spy
}
test("a port the system refuses falls back to a free one", async () => {
  const listen = failNextListen("EACCES")
  const root = "test/fixtures/shop"
  const s = await startServer({ rootDir: root, graph: indexProject(root), reindex: () => indexProject(root),
    webDir: tree({ "index.html": "<html>ok</html>" }) })
  expect(listen.mock.calls.map((call) => call[0])).toEqual([DEFAULT_PORT, 0])
  expect(s.port).not.toBe(DEFAULT_PORT)
  expect(await (await fetch(s.url + "/")).text()).toContain("ok")
  await s.close()
})
test("another listen error does not fall back", async () => {
  failNextListen("EADDRNOTAVAIL")
  const root = "test/fixtures/shop"
  await expect(startServer({ rootDir: root, graph: indexProject(root), reindex: () => indexProject(root),
    webDir: tree({ "index.html": "<html>ok</html>" }), port: 4519 })).rejects.toMatchObject({ code: "EADDRNOTAVAIL" })
})
test("a foreign Origin is rejected; answers carry nosniff and no-store", async () => {
  const s = await start("test/fixtures/shop")
  expect((await raw(s.port, "POST", "/api/reindex", { Origin: "https://evil.example" })).statusCode).toBe(403)
  const own = await raw(s.port, "GET", "/api/graph", { Origin: `http://localhost:${s.port}` })
  expect(own.statusCode).toBe(200)
  expect(own.headers["x-content-type-options"]).toBe("nosniff")
  expect(own.headers["cache-control"]).toBe("no-store")
  expect(own.headers["access-control-allow-origin"]).toBeUndefined()
  await s.close()
})
test("a query string does not change which static file is served", async () => {
  const s = await start("test/fixtures/shop")
  expect(await (await fetch(s.url + "/?x=1")).text()).toContain("ok")
  await s.close()
})
test("without a built web app the root says what to do", async () => {
  const root = tree({ "a.js": "" })
  const s = await startServer({ rootDir: root, graph: indexProject(root), reindex: () => indexProject(root),
    webDir: join(root, "no-such-dir"), port: 0 })
  expect(await (await fetch(s.url + "/")).text()).toContain("The web app is not built. Run: npm run build")
  await s.close()
})
test("a failed reindex answers 500 and keeps the graph", async () => {
  const root = "test/fixtures/shop"
  const s = await startServer({ rootDir: root, graph: indexProject(root), reindex: () => { throw new Error("boom") },
    webDir: tree({ "index.html": "<html>ok</html>" }), port: 0 })
  const res = await fetch(s.url + "/api/reindex", { method: "POST" })
  expect(res.status).toBe(500)
  expect(await res.json()).toEqual({ error: "boom" })
  expect((await (await fetch(s.url + "/api/graph")).json()).files).toHaveLength(10)
  await s.close()
})

const rawBody = (port: number, path: string) => new Promise<{ status: number; body: string }>((resolve) =>
  http.get({ host: "127.0.0.1", port, path }, (res) => {
    let body = ""
    res.setEncoding("utf8").on("data", (c) => (body += c)).on("end", () => resolve({ status: res.statusCode!, body }))
  }))

test("a path that leaves the web folder never reaches a file outside it", async () => {
  const root = tree({ "secret.txt": "TOP-SECRET", "web/index.html": "<html>ok</html>", "outside/leak.txt": "TOP-SECRET" })
  symlinkSync(join(root, "outside"), join(root, "web", "link"), "junction")     // a folder link from inside the web folder to outside it
  const s = await startServer({ rootDir: "test/fixtures/shop", graph: indexProject("test/fixtures/shop"),
    reindex: () => indexProject("test/fixtures/shop"), webDir: join(root, "web"), port: 0 })
  for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/..%5csecret.txt", "/link/leak.txt"]) {
    const res = await rawBody(s.port, path)
    expect(res.status, path).toBe(404)
    expect(res.body, path).not.toContain("TOP-SECRET")
  }
  expect((await rawBody(s.port, "/index.html")).body).toContain("ok")              // the folder itself is still served
  await s.close()
})
