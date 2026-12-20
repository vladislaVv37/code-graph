#!/usr/bin/env node
import { existsSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { blastRadius, blastReport } from "../core/graph/blast.js"
import { buildIndex } from "../core/graph/index.js"
import { resolveQuery } from "../core/graph/search.js"
import { indexProject } from "../core/indexer/indexProject.js"
import { messages as m, type Messages } from "../i18n/index.js"
import { DEFAULT_PORT, startServer } from "../server/server.js"
import { formatBlast, formatStats } from "./format.js"
import { openBrowser } from "./open.js"

export interface CliIO {
  stdout(text: string): void
  stderr(text: string): void
  cwd: string
  /** `serve` runs until this signal aborts. */
  signal?: AbortSignal
}

const OPTIONS = {
  json: { type: "boolean" },
  out: { type: "string" },
  ignore: { type: "string", multiple: true },
  "no-unsure": { type: "boolean" },
  "no-open": { type: "boolean" },
  port: { type: "string" },
  help: { type: "boolean" },
} as const

/** The built web app: `dist/web` in the tool's own package root, two folders up from src/cli and from dist/cli. */
const WEB_DIR = fileURLToPath(new URL("../../dist/web", import.meta.url))

/** Runs one command and returns the exit code: 0 success, 1 error, 2 query not found or ambiguous. */
export async function runCli(argv: string[], io: CliIO): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (error) {
    io.stderr(m.badArguments(error instanceof Error ? error.message : String(error)))
    return 1
  }
  const { values, positionals } = parsed
  if (values.help) {
    io.stdout(m.usage)
    return 0
  }

  const command = ["serve", "blast", "index"].includes(positionals[0] ?? "") ? positionals.shift()! : "serve"
  if (command === "blast" && positionals.length === 0) {
    io.stderr(m.missingQuery)
    return 1
  }
  const query = command === "blast" ? positionals.shift()! : ""
  if (positionals.length > 1) {
    io.stderr(m.badArguments(positionals.join(" ")))
    return 1
  }
  const dir = positionals[0] ?? "."

  let port: number | undefined
  if (command === "serve" && values.port !== undefined) {
    port = /^\d+$/.test(values.port) ? Number(values.port) : NaN
    if (!(port <= 65535)) {
      io.stderr(m.badPort(values.port))
      return 1
    }
  }

  const graph = loadGraph(dir, values.ignore ?? [], io, m)
  if (typeof graph === "number") return graph

  if (command === "serve") {
    const root = resolve(io.cwd, dir), ignore = values.ignore ?? []
    let server
    try {
      server = await startServer({ rootDir: root, graph, reindex: () => indexProject(root, { ignore }), webDir: WEB_DIR, port })
    } catch (error) {
      io.stderr(m.serverFailed(port ?? DEFAULT_PORT, error instanceof Error ? error.message : String(error)))
      return 1
    }
    io.stdout(m.serveRunning(server.url))
    if (!values["no-open"]) openBrowser(server.url)
    if (io.signal && !io.signal.aborted) await new Promise<void>((done) => io.signal!.addEventListener("abort", () => done(), { once: true }))
    else if (!io.signal) await new Promise<void>(() => {})
    await server.close()
    return 0
  }

  if (command === "index") {
    if (values.out !== undefined) {
      try {
        writeFileSync(resolve(io.cwd, values.out), JSON.stringify(graph))
      } catch {
        io.stderr(m.cannotWrite(values.out))
        return 1
      }
    }
    io.stdout(values.json ? JSON.stringify(graph) : formatStats(graph, m))
    return 0
  }

  const index = buildIndex(graph)
  const resolution = resolveQuery(index, query)
  if (resolution.status === "not-found") {
    io.stderr(m.notFound(query))
    return 2
  }
  if (resolution.status === "ambiguous") {
    // The id of an entry point does not say where it is (`route:GET /users~2`): every candidate carries its place
    const { candidates } = resolution
    const idWidth = Math.max(...candidates.map((c) => c.id.length))
    const where = (c: (typeof candidates)[number]) => (c.line === undefined ? c.file : `${c.file}:${c.line}`)
    const list = [m.ambiguous(query), ...candidates.map((c) => `  ${c.id.padEnd(idWidth)}  ${where(c)}`)].join("\n")
    if (values.json) io.stderr(list)
    else io.stdout(list)
    return 2
  }
  const report = blastReport(index, blastRadius(index, resolution.targets, { includeUnsure: !values["no-unsure"] }))
  io.stdout(values.json ? JSON.stringify(report, null, 2) : formatBlast(report, m))
  return 0
}

/** Indexes the directory; on failure prints one line to stderr and returns the exit code instead. */
function loadGraph(dir: string, ignore: string[], io: CliIO, m: Messages) {
  const root = resolve(io.cwd, dir)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    io.stderr(m.dirNotFound(dir))
    return 1
  }
  try {
    const graph = indexProject(root, { ignore })
    if (graph.files.length === 0) {
      io.stderr(m.noSourceFiles(dir))
      return 1
    }
    return graph
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error))
    return 1
  }
}

function isMain(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) {
  const stop = new AbortController()
  for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => stop.abort())
  const code = await runCli(process.argv.slice(2), {
    stdout: (text) => void process.stdout.write(text + "\n"),
    stderr: (text) => void process.stderr.write(text + "\n"),
    cwd: process.cwd(),
    signal: stop.signal,
  })
  process.exitCode = code
}
