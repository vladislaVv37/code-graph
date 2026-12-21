import { beforeEach, onTestFinished, vi } from "vitest"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { startServer, type ServerOptions } from "../../src/server/server.js"
import { isolateGit } from "../core/helpers/repo.js"
import { tree } from "../core/helpers/tree.js"

isolateGit()
beforeEach(() => { vi.stubEnv("CODEGRAPH_HOME", tree({})) })

export const start = async (root: string, options: Partial<ServerOptions> = {}) => {
  let graph = indexProject(root)
  const server = await startServer({ rootDir: root, graph, reindex: () => (graph = indexProject(root)), webDir: tree({ "index.html": "ok" }), port: 0, ...options })
  onTestFinished(() => server.close())
  const get = async (path: string) => { const res = await fetch(server.url + path); return { status: res.status, body: await res.json() } }
  const post = async (path: string, body?: unknown) => {
    const res = await fetch(server.url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
  return { ...server, get, post }
}
