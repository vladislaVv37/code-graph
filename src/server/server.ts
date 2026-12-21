import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { extname, isAbsolute, join, relative, resolve } from "node:path"
import { BaseError, baseErrorText, comparisonBases, listBases, loadBase, noBaseWarnings, warningTexts } from "../core/bases.js"
import { parseBaseId } from "../core/changes/baseId.js"
import { LayerConfigError } from "../core/changes/layers.js"
import { buildReport } from "../core/changes/report.js"
import { earlierFromGit, earlierSource, gitDifferences, type BaseWarning } from "../core/git/earlier.js"
import { findRepo, resolveCommit, type GitRepo } from "../core/git/git.js"
import { indexProject } from "../core/indexer/indexProject.js"
import { readLayerRules } from "../core/indexer/projectConfig.js"
import type { BaseInfo, BasesAnswer, Graph } from "../core/model.js"
import { isSnapshotName, saveSnapshot, SnapshotError } from "../core/snapshots/store.js"
import { readNodeSource } from "../core/source.js"
import { diskView } from "../core/view/disk.js"
import { messages as m } from "../i18n/index.js"

export const DEFAULT_PORT = 4517

export interface ServerOptions {
  rootDir: string
  graph: Graph
  reindex: () => Graph
  webDir: string
  port?: number                    // DEFAULT_PORT when omitted; 0 means any free port
  ignore?: string[]
  autoChanges?: boolean
}
export interface RunningServer { url: string; port: number; close(): Promise<void> }

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"])
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".map": "application/json; charset=utf-8",
}

const LOCK_FILES = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "node_modules/.package-lock.json"]

function dependencyStamp(root: string): string {
  return LOCK_FILES.map(file => {
    const stat = statSync(join(root, file), { throwIfNoEntry: false })
    return stat ? `${stat.size}:${stat.mtimeMs}` : "-"
  }).join("|")
}

interface CachedCommit { graph: Graph; warnings: BaseWarning[]; stamp: string }

/** Keep no more than 1 KiB even when a request arrives in many chunks. */
async function snapshotBody(req: IncomingMessage): Promise<{ name?: string } | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size <= 1024) chunks.push(chunk)
  }
  if (size > 1024) return null
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => key !== "name")) return null
    if (value.name !== undefined && (typeof value.name !== "string" || !isSnapshotName(value.name))) return null
    return value
  } catch {
    return null
  }
}

/** True when the value of a Host header (host[:port]) or an Origin header (scheme://host[:port]) names this machine. */
function isLocalName(value: string, isOrigin: boolean): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(isOrigin ? value : `http://${value}`).hostname)
  } catch {
    return false
  }
}

/**
 * Starts the local server on 127.0.0.1. A port that is taken (EADDRINUSE) or refused by the system (EACCES) falls back
 * to a free one, for the default port and a given one alike; any other error rejects.
 */
export function startServer(options: ServerOptions): Promise<RunningServer> {
  const { rootDir, webDir: web, reindex, ignore, autoChanges = true } = options
  const initial = { graph: options.graph, startedAt: new Date().toISOString() }
  let graph = initial.graph
  let refreshed = false
  const session = () => refreshed ? initial : undefined
  const cache = new Map<string, CachedCommit>()

  function commitGraph(id: string, repo: GitRepo, commit: string, diff: ReturnType<typeof gitDifferences>): CachedCommit {
    // Only the earlier indexing knows which changed paths outside the project the compiler actually used.
    const stamp = dependencyStamp(rootDir) + "|" + diff.outsideKey
    let entry = cache.get(id)
    if (!entry || entry.stamp !== stamp) {
      const earlier = earlierFromGit(rootDir, repo, commit, { current: graph, ignore }, diff)
      // The CLI indexes immediately before comparing. Here an edit can be reverted
      // between Refresh and this request, so a clean tree need not match our graph.
      const committed = earlier.graph === graph ? indexProject(rootDir, { view: earlier.view, ignore }) : earlier.graph
      // The view depends on the working tree and must not outlive the request.
      entry = { graph: committed, warnings: earlier.warnings.filter(w => w.kind !== "settings-differ"), stamp }
    }
    cache.delete(id)
    cache.set(id, entry)
    if (cache.size > 2) cache.delete(cache.keys().next().value!)
    return diff.settings ? { ...entry, warnings: [diff.settings, ...entry.warnings] } : entry
  }

  function commitRepo(id: string) {
    const repo = findRepo(rootDir)
    if (!repo) throw new BaseError("not-found", id)
    return repo
  }

  function changes(base: string | null) {
    const rules = readLayerRules(diskView(rootDir))
    const available = base === null || base.startsWith("git:") ? comparisonBases(rootDir, session()) : null
    const choices = available?.choices ?? null
    const id = base ?? choices?.default
    const ref = id && parseBaseId(id)
    if (!id || !ref) return buildReport(null, graph, rules, null, noBaseWarnings(rootDir, choices))
    if (ref.kind === "git") {
      const repo = available?.git?.repo ?? commitRepo(id)
      // The same hash may be HEAD today and a regular commit tomorrow. A pinned
      // commit can also fall out of the list of recent choices.
      let info: BaseInfo | undefined = choices?.options.find(option => option.id === id)?.info
      if (!info) {
        const commit = resolveCommit(repo, ref.commit)
        if (!commit) throw new BaseError("not-found", id)
        info = { kind: "git", commit: ref.commit, subject: commit.subject, label: ref.commit.slice(0, 7) + " " + commit.subject }
      }
      const earlier = commitGraph(id, repo, ref.commit, gitDifferences(rootDir, repo, ref.commit, available?.git))
      return buildReport(earlier.graph, graph, rules, info, warningTexts(earlier.warnings, m))
    }
    try {
      const earlier = loadBase(rootDir, id, { current: graph, ignore, session: session() })
      return buildReport(earlier.graph, graph, rules, earlier.info, warningTexts(earlier.warnings, m))
    } catch (error) {
      if (base !== null || ref.kind !== "snapshot" || !(error instanceof BaseError || error instanceof SnapshotError)) throw error
      const reason = error instanceof BaseError ? baseErrorText(error, m) : m.changes.unreadable(error.snapshot)
      return buildReport(null, graph, rules, null, [m.changes.snapshotNotUsed(reason)])
    }
  }

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer, noStore = false) => {
    res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...(noStore ? { "Cache-Control": "no-store" } : {}) })
    res.end(body)
  }
  const json = (res: ServerResponse, status: number, body: unknown) =>
    send(res, status, "application/json; charset=utf-8", JSON.stringify(body), true)
  const fail = (res: ServerResponse, status: number, error: string) => json(res, status, { error })

  const serveStatic = (res: ServerResponse, rawPath: string) => {
    let decoded: string
    try {
      decoded = decodeURIComponent(rawPath)
    } catch {
      return fail(res, 404, m.server.notFound)
    }
    if (decoded.includes("\0")) return fail(res, 404, m.server.notFound)
    if (!existsSync(web)) return send(res, 200, "text/plain; charset=utf-8", m.webNotBuilt)
    try {
      const webDir = realpathSync(web)
      const file = realpathSync(resolve(webDir, "." + (decoded.endsWith("/") ? decoded + "index.html" : decoded)))
      const rel = relative(webDir, file)
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || !statSync(file).isFile()) return fail(res, 404, m.server.notFound)
      send(res, 200, CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", readFileSync(file))
    } catch {
      fail(res, 404, m.server.notFound)
    }
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host, origin = req.headers.origin
    if ((host !== undefined && !isLocalName(host, false)) || (origin !== undefined && !isLocalName(origin, true))) {
      return fail(res, 403, m.server.forbidden)
    }
    const target = req.url ?? "/"
    const queryAt = target.indexOf("?")
    const path = queryAt < 0 ? target : target.slice(0, queryAt)
    const query = new URLSearchParams(queryAt < 0 ? "" : target.slice(queryAt + 1))
    const method = req.method ?? "GET"

    if (path.startsWith("/api/")) {
      const wrongMethod = () => fail(res, 405, m.server.wrongMethod)
      if (path === "/api/graph") return method === "GET" ? json(res, 200, graph) : wrongMethod()
      if (path === "/api/bases") {
        if (method !== "GET") return wrongMethod()
        const answer: BasesAnswer = { ...listBases(rootDir, session()), auto: autoChanges }
        return json(res, 200, answer)
      }
      if (path === "/api/snapshots") {
        if (method !== "POST") return wrongMethod()
        const body = await snapshotBody(req)
        if (!body) return fail(res, 400, m.server.badSnapshot)
        return json(res, 200, saveSnapshot(rootDir, graph, body.name))
      }
      const base = query.get("base")
      const ref = base === null ? null : parseBaseId(base)
      if ((path === "/api/source" || path === "/api/changes") && base !== null
        && (!ref || ref.kind === "file" || query.getAll("base").length !== 1)) return fail(res, 400, m.server.badBase)
      if (path === "/api/changes") return method === "GET" ? json(res, 200, changes(base)) : wrongMethod()
      if (path === "/api/source") {
        if (method !== "GET") return wrongMethod()
        const id = query.get("id")
        if (!id) return fail(res, 400, m.server.missingId)
        if (base !== null && ref) {
          if (ref.kind !== "git") return fail(res, 404, m.server.noEarlierCode)
          const repo = commitRepo(base)
          if (!resolveCommit(repo, ref.commit)) throw new BaseError("not-found", base)
          const diff = gitDifferences(rootDir, repo, ref.commit)
          const earlier = commitGraph(base, repo, ref.commit, diff)
          if (!earlier.graph.nodes.some(n => n.id === id)) return fail(res, 404, m.server.unknownNode(id))
          return json(res, 200, earlierSource(rootDir, repo, ref.commit, earlier.graph, id, diff))
        }
        if (!graph.nodes.some(n => n.id === id)) return fail(res, 404, m.server.unknownNode(id))
        return json(res, 200, readNodeSource(graph, rootDir, id))
      }
      if (path === "/api/reindex") {
        if (method !== "POST") return wrongMethod()
        graph = reindex()
        refreshed = true
        return json(res, 200, graph)
      }
      return fail(res, 404, m.server.notFound)
    }
    if (method !== "GET") return fail(res, 405, m.server.wrongMethod)
    serveStatic(res, path)
  }

  const server: Server = createServer(async (req, res) => {
    try {
      await handle(req, res)
    } catch (error) {
      if (res.headersSent) res.destroy()
      else if (error instanceof BaseError) fail(res, error.code === "not-found" ? 404 : 409, baseErrorText(error, m))
      else if (error instanceof LayerConfigError) fail(res, 400, error.message)
      else if (error instanceof SnapshotError) {
        if (error.code === "name-taken") fail(res, 409, m.changes.taken(error.snapshot))
        else if (error.code === "bad-name") fail(res, 400, m.changes.badName)
        else fail(res, 500, m.changes.unreadable(error.snapshot))
      }
      else fail(res, 500, error instanceof Error ? error.message : String(error))
    }
  })

  const listen = (port: number) => new Promise<void>((done, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => { server.off("error", reject); done() })
  })
  // a port that cannot be used, because another program has it or because the system refuses it (on Windows,
  // ranges reserved by Hyper-V, WSL 2 or Docker give EACCES), falls back to a free port; other errors are left
  const wanted = options.port ?? DEFAULT_PORT
  return listen(wanted)
    .catch((error: NodeJS.ErrnoException) => {
      if (wanted !== 0 && (error.code === "EADDRINUSE" || error.code === "EACCES")) return listen(0)
      throw error
    })
    .then(() => {
      const port = (server.address() as { port: number }).port
      return {
        url: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise<void>((done, reject) => {
          server.close((error) => (error ? reject(error) : done()))
          server.closeAllConnections()
        }),
      }
    })
}
