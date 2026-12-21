#!/usr/bin/env node
import { existsSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import type { Writable } from "node:stream"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { BaseError, baseErrorText, comparisonBases, loadBase, noBaseWarnings, resolveBaseArg, warningTexts, type LoadedBase } from "../core/bases.js"
import { buildReport } from "../core/changes/report.js"
import { shortTime } from "../core/changes/titles.js"
import { blastRadius, blastReport } from "../core/graph/blast.js"
import { analysisWarnings, scanWarnings } from "../core/graph/diagnostics.js"
import { buildIndex, type GraphIndex } from "../core/graph/index.js"
import { pathBetween, pathReport } from "../core/graph/path.js"
import { resolveQuery, search } from "../core/graph/search.js"
import { trail, trailReport } from "../core/graph/trail.js"
import { indexProject, readToolVersion } from "../core/indexer/indexProject.js"
import { readLayerRules } from "../core/indexer/projectConfig.js"
import type { Graph } from "../core/model.js"
import {
  deleteAllSnapshots, deleteSnapshot, isSnapshotName, listSnapshots, saveSnapshot, snapshotDir, SnapshotError,
} from "../core/snapshots/store.js"
import { diskView } from "../core/view/disk.js"
import { messages as m, type Messages } from "../i18n/index.js"
import { projectFingerprint } from "../mcp/fingerprint.js"
import { DEFAULT_PORT, startServer } from "../server/server.js"
import { formatBlast, formatChanges, formatStats } from "./format.js"
import { openBrowser } from "./open.js"
import { formatPath, formatTrail } from "./trail.js"

export interface CliIO {
  stdout(text: string): void
  stderr(text: string): void
  progress?(text: string): void
  cwd: string
  /** `serve` and `mcp` also stop when this signal aborts. */
  signal?: AbortSignal
}

const OPTIONS = {
  json: { type: "boolean" },
  out: { type: "string" },
  base: { type: "string" },
  to: { type: "string" },
  depth: { type: "string" },
  all: { type: "boolean" },
  name: { type: "string" },
  list: { type: "boolean" },
  delete: { type: "string" },
  "delete-all": { type: "boolean" },
  ignore: { type: "string", multiple: true },
  "no-unsure": { type: "boolean" },
  "no-open": { type: "boolean" },
  "no-changes": { type: "boolean" },
  activity: { type: "boolean" },
  "clear-activity": { type: "boolean" },
  port: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const

const FLAGS: Record<string, readonly string[]> = {
  serve: ["no-open", "no-changes", "port", "ignore"],
  mcp: ["activity", "clear-activity", "ignore"],
  index: ["out", "json", "ignore"],
  blast: ["json", "no-unsure", "ignore"],
  trail: ["to", "depth", "all", "json", "no-unsure", "ignore"],
  diff: ["base", "all", "json", "ignore"],
  snapshot: ["name", "list", "delete", "delete-all", "ignore"],
} as const

/** The built web app: `dist/web` in the tool's own package root, two folders up from src/cli and from dist/cli. */
const WEB_DIR = fileURLToPath(new URL("../../dist/web", import.meta.url))

type Parsed = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>

/** Runs one command. Exit 2 means a query, earlier state or snapshot could not be selected. */
export async function runCli(argv: string[], io: CliIO): Promise<number> {
  let parsed: Parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (error) {
    io.stderr(m.badArguments(error instanceof Error ? error.message : String(error)))
    return 1
  }
  const { values, positionals } = parsed
  if (values.help || positionals[0] === "help") {
    io.stdout(m.usage)
    return 0
  }

  if (values.version) {
    io.stdout(readToolVersion())
    return 0
  }
  const first = positionals[0]
  const explicit = first !== undefined && Object.hasOwn(FLAGS, first)
  const command = explicit ? positionals.shift()! : "serve"
  if (!explicit && first && /^[a-z][a-z0-9-]*$/i.test(first) && !existsSync(resolve(io.cwd, first))) {
    io.stderr(m.unknownCommand(first, [...Object.keys(FLAGS), "help"]))
    return 1
  }
  const managesSnapshots = values.list || values.delete !== undefined || values["delete-all"]
  for (const flag of Object.keys(values)) {
    if (!FLAGS[command].includes(flag) || (flag === "ignore" && managesSnapshots)) {
      io.stderr(m.badArguments(m.misplaced(flag, command)))
      return 1
    }
  }
  const snapshotOps = [values.name, values.list, values.delete, values["delete-all"]].filter(x => x !== undefined)
  if (snapshotOps.length > 1) {
    io.stderr(m.badArguments(argv.join(" ")))
    return 1
  }
  const needsQuery = command === "blast" || command === "trail"
  if (needsQuery && positionals.length === 0) {
    io.stderr(command === "trail" ? m.trail.missingQuery : m.missingQuery)
    return 1
  }
  if (values.depth !== undefined && (!/^\d+$/.test(values.depth) || !Number.isSafeInteger(Number(values.depth)))) {
    io.stderr(m.badArguments(m.trail.badDepth))
    return 1
  }
  if (values.to !== undefined && (values.depth !== undefined || values.all)) {
    io.stderr(m.badArguments(m.misplaced(values.all ? "all" : "depth", "trail --to")))
    return 1
  }
  const query = needsQuery ? positionals.shift()! : ""
  if (positionals.length > 1) {
    io.stderr(m.badArguments(positionals.join(" ")))
    return 1
  }
  const dir = positionals[0] ?? (command === "mcp" && process.env.CLAUDE_PROJECT_DIR || ".")
  const root = resolve(io.cwd, dir), ignore = values.ignore ?? []
  if (command === "mcp") {
    try {
      if (values["clear-activity"]) {
        if (values.activity || values.ignore) {
          io.stderr(m.badArguments(m.misplaced(values.activity ? "activity" : "ignore", "mcp --clear-activity")))
          return 1
        }
        const { clearActivity } = await import("../mcp/activity.js")
        clearActivity(root)
      } else {
        const { runMcp } = await import("../mcp/server.js")
        await runMcp({ root, ignore, version: readToolVersion(), signal: io.signal, log: text => io.stderr(text),
          activity: values.activity || process.env.CODEGRAPH_ACTIVITY === "1" })
      }
      return 0
    } catch (error) {
      io.stderr(error instanceof Error ? error.message : String(error))
      return 1
    }
  }

  let port: number | undefined
  if (command === "serve" && values.port !== undefined) {
    port = /^\d+$/.test(values.port) ? Number(values.port) : NaN
    if (!(port <= 65535)) {
      io.stderr(m.badPort(values.port))
      return 1
    }
  }

  if (command === "snapshot") return snapshot(dir, values, io)
  const fingerprint = command === "serve" ? projectFingerprint(root, ignore) : undefined
  let before: string | undefined
  try { before = fingerprint?.() } catch { /* loadGraph reports unreadable projects */ }
  const graph = loadGraph(dir, ignore, io, m, command)
  if (typeof graph === "number") return graph
  if (command === "diff") return diff(graph, values, io)

  if (command === "serve") {
    let server
    try {
      server = await startServer({ rootDir: root, graph, reindex: () => indexProject(root, { ignore }), webDir: WEB_DIR, port,
        ignore, before, autoChanges: !values["no-changes"] })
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
  const resolution = select(index, query, !!values.json, io, command === "trail")
  if (!resolution) return 2
  const options = { includeUnsure: !values["no-unsure"] }
  if (command === "trail") {
    if (values.to !== undefined) {
      const goal = select(index, values.to, !!values.json, io)
      if (!goal) return 2
      const report = pathReport(index, pathBetween(index, resolution.targets, goal.targets, options))
      io.stdout(values.json ? JSON.stringify(report) : formatPath(report, m))
      return report.path.found ? 0 : 2
    }
    const start = { nodes: resolution.targets, ...(resolution.entryPoint && { entryPoint: resolution.entryPoint }) }
    const report = trailReport(index, trail(index, start, {
      ...options, maxDepth: values.depth === undefined ? undefined : Number(values.depth),
    }))
    io.stdout(values.json ? JSON.stringify(report) : formatTrail(report, m, !!values.all))
    return 0
  }
  const report = blastReport(index, blastRadius(index, resolution.targets, options))
  io.stdout(values.json ? JSON.stringify(report, null, 2) : formatBlast(report, m))
  return 0
}

/** The same lookup and diagnostic rules apply to blast, the start and the destination. */
function select(index: GraphIndex, query: string, json: boolean, io: CliIO, keepEntry = false) {
  const resolution = resolveQuery(index, query, { keepEntry })
  const { graph } = index
  if (resolution.status === "not-found") {
    io.stderr(m.notFound(query))
    const hits = search(index, query, 5)
    if (hits.length) io.stderr(m.suggestions(hits.map(hit => hit.id)))
    for (const warning of analysisWarnings(graph)) io.stderr(m.changes.warning(warning))
    return
  }
  if (resolution.status === "ambiguous") {
    // The id of an entry point does not say where it is (`route:GET /users~2`): every candidate carries its place
    const { candidates } = resolution
    const idWidth = candidates.reduce((width, c) => Math.max(width, c.id.length), 0)
    const where = (c: (typeof candidates)[number]) => (c.line === undefined ? c.file : `${c.file}:${c.line}`)
    const list = [m.ambiguous(query), ...candidates.map((c) => `  ${c.id.padEnd(idWidth)}  ${where(c)}`)].join("\n")
    if (json) io.stderr(list)
    else io.stdout(list)
    for (const warning of analysisWarnings(graph)) io.stderr(m.changes.warning(warning))
    return
  }
  return resolution
}

function snapshot(dir: string, values: Parsed["values"], io: CliIO): number {
  const root = resolve(io.cwd, dir)
  const c = m.changes
  try {
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      io.stderr(m.dirNotFound(dir))
      return 1
    }
    // Listing and deleting still work when the project can no longer be indexed.
    if (values.list) {
      const saved = listSnapshots(root)
      const folder = snapshotDir(root)
      io.stdout(saved.length ? c.keptIn(folder) : c.noneKept(folder))
      for (const item of saved) io.stdout(`${item.name}   ${shortTime(item.savedAt)}`)
    } else if (values.delete !== undefined) {
      if (!isSnapshotName(values.delete)) throw new SnapshotError("bad-name", values.delete)
      if (!deleteSnapshot(root, values.delete)) {
        io.stderr(c.noSnapshot(values.delete))
        return 2
      }
      io.stdout(c.deletedSnapshot(values.delete))
    } else if (values["delete-all"]) {
      io.stdout(c.deletedCount(deleteAllSnapshots(root)))
    } else {
      const graph = loadGraph(dir, values.ignore ?? [], io, m, "snapshot")
      if (typeof graph === "number") return graph
      const saved = saveSnapshot(root, graph, values.name)
      io.stdout(c.savedSnapshot(saved.name))
      io.stdout(snapshotDir(root))
    }
    return 0
  } catch (error) {
    if (error instanceof SnapshotError) {
      io.stderr(error.code === "bad-name" ? c.badName : error.code === "name-taken" ? c.taken(error.snapshot) : c.unreadable(error.snapshot))
    } else io.stderr(error instanceof Error ? error.message : String(error))
    return 1
  }
}

function diff(graph: Graph, values: Parsed["values"], io: CliIO): number {
  const root = graph.root
  try {
    const rules = readLayerRules(diskView(root))
    const available = values.base === undefined ? comparisonBases(root) : null
    const bases = available?.choices ?? null
    const id = values.base !== undefined ? resolveBaseArg(root, values.base, io.cwd) : bases!.default
    const warnings = id ? [] : noBaseWarnings(root, bases)
    let earlier: LoadedBase | null = null
    if (id) {
      try {
        earlier = loadBase(root, id, { current: graph, ignore: values.ignore }, available?.git)
        warnings.push(...warningTexts(earlier.warnings, m))
      } catch (error) {
        if (!(error instanceof BaseError || error instanceof SnapshotError)) throw error
        const reason = error instanceof BaseError ? baseErrorText(error, m) : m.changes.unreadable(error.snapshot)
        if (values.base !== undefined || !id.startsWith("snapshot:")) {
          io.stderr(reason)
          return 2
        }
        warnings.push(m.changes.snapshotNotUsed(reason))
      }
    }
    const report = buildReport(earlier?.graph ?? null, graph, rules, earlier?.info ?? null, warnings)
    const inGit = bases?.options.some(option => option.info.kind === "git") ?? false
    io.stdout(values.json ? JSON.stringify(report) : formatChanges(report, graph, m, { all: !!values.all, inGit }))
    return 0
  } catch (error) {
    if (error instanceof BaseError) {
      io.stderr(baseErrorText(error, m))
      return 2
    }
    if (error instanceof SnapshotError) io.stderr(m.changes.unreadable(error.snapshot))
    else io.stderr(error instanceof Error ? error.message : String(error))
    return 1
  }
}

/** Show the main sources of a large scan before the slower compiler work starts. */
function scanSummary(paths: readonly string[], m: Messages): string | undefined {
  if (paths.length < 50) return
  const counts = new Map<string, number>()
  for (const path of paths) {
    const slash = path.indexOf("/")
    if (slash < 0) continue
    const folder = path.slice(0, slash)
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  if (!counts.size) return
  const largest = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3)
  return m.diagnostics.folders(paths.length, largest.map(([folder, count]) => `${folder}/ (${count})`))
}

/** A comparison can have an empty current side after the last file was removed. */
function loadGraph(dir: string, ignore: string[], io: CliIO, m: Messages, command: string) {
  const root = resolve(io.cwd, dir)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    io.stderr(m.dirNotFound(dir))
    return 1
  }
  try {
    const graph = indexProject(root, { ignore, onProgress: command === "serve" ? (stage, paths) => {
      const summary = paths && scanSummary(paths, m)
      if (summary) io.progress?.(summary)
      io.progress?.(m.progress[stage])
    } : undefined })
    const empty = !graph.files.length && command !== "diff"
    const warnings = empty || command === "serve" || command === "snapshot" ? analysisWarnings(graph)
      : command === "index" ? scanWarnings(graph.stats) : []
    for (const warning of warnings) io.stderr(m.changes.warning(warning))
    if (empty) {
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

/** A pipe consumer like head may finish before a large JSON write. Preserve all other I/O errors. */
export function handleOutputErrors(output: Writable, stop: AbortController): void {
  output.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error
    stop.abort()
  })
}

if (isMain()) {
  const stop = new AbortController()
  handleOutputErrors(process.stdout, stop)
  for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => stop.abort())
  const code = await runCli(process.argv.slice(2), {
    stdout: (text) => void process.stdout.write(text + "\n"),
    stderr: (text) => void process.stderr.write(text + "\n"),
    progress: text => void process.stderr.write(text + "\n"),
    cwd: process.cwd(),
    signal: stop.signal,
  })
  process.exitCode = code
}
