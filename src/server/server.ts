import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { extname, isAbsolute, join, relative, resolve } from "node:path"
import { readNodeSource } from "../core/source.js"
import type { Graph } from "../core/model.js"
import { messages as m } from "../i18n/index.js"

export const DEFAULT_PORT = 4517

export interface ServerOptions {
  rootDir: string
  graph: Graph
  reindex: () => Graph
  webDir: string
  port?: number                    // DEFAULT_PORT when omitted; 0 means any free port
}
export interface RunningServer { url: string; port: number; close(): Promise<void> }

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"])
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".map": "application/json; charset=utf-8",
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
  let graph = options.graph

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
      return fail(res, 404, "Not found")
    }
    if (decoded.includes("\0")) return fail(res, 404, "Not found")
    if (!existsSync(options.webDir)) return send(res, 200, "text/plain; charset=utf-8", m.webNotBuilt)
    try {
      const webDir = realpathSync(options.webDir)
      const file = realpathSync(resolve(webDir, "." + (decoded.endsWith("/") ? decoded + "index.html" : decoded)))
      const rel = relative(webDir, file)
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || !statSync(file).isFile()) return fail(res, 404, "Not found")
      send(res, 200, CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", readFileSync(file))
    } catch {
      fail(res, 404, "Not found")
    }
  }

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host, origin = req.headers.origin
    if ((host !== undefined && !isLocalName(host, false)) || (origin !== undefined && !isLocalName(origin, true))) {
      return fail(res, 403, "Forbidden")
    }
    const target = req.url ?? "/"
    const queryAt = target.indexOf("?")
    const path = queryAt < 0 ? target : target.slice(0, queryAt)
    const query = new URLSearchParams(queryAt < 0 ? "" : target.slice(queryAt + 1))
    const method = req.method ?? "GET"

    if (path.startsWith("/api/")) {
      if (path === "/api/graph") return method === "GET" ? json(res, 200, graph) : fail(res, 405, "Method not allowed")
      if (path === "/api/source") {
        if (method !== "GET") return fail(res, 405, "Method not allowed")
        const id = query.get("id")
        if (!id) return fail(res, 400, "Missing id")
        if (!graph.nodes.some((n) => n.id === id)) return fail(res, 404, `Unknown node: ${id}`)
        return json(res, 200, readNodeSource(graph, options.rootDir, id))
      }
      if (path === "/api/reindex") {
        if (method !== "POST") return fail(res, 405, "Method not allowed")
        graph = options.reindex()
        return json(res, 200, graph)
      }
      return fail(res, 404, "Not found")
    }
    if (method !== "GET") return fail(res, 405, "Method not allowed")
    serveStatic(res, path)
  }

  const server: Server = createServer((req, res) => {
    try {
      handle(req, res)
    } catch (error) {
      if (res.headersSent) res.destroy()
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
