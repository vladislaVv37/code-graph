import { randomUUID } from "node:crypto"
import {
  appendFileSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { GraphIndex } from "../core/graph/index.js"
import type { ActivityEntry } from "../core/model.js"
import { dataDir, projectKey } from "../core/snapshots/store.js"
import type { Fields } from "./page.js"
import { short } from "./problem.js"

const MAX_IDS = 300
const MAX_SIZE = 1024 * 1024
let sequence = 0

export function activityFile(root: string) {
  const dir = resolve(dataDir(), "activity")
  // CODEGRAPH_HOME can be set to a relative path. Even then a tool must not write in the project.
  let ancestor = dir
  while (!lstatSync(ancestor, { throwIfNoEntry: false }) && ancestor !== dirname(ancestor)) ancestor = dirname(ancestor)
  const target = resolve(realpathSync.native(ancestor), relative(ancestor, dir))
  const rel = relative(realpathSync.native(root), target)
  if (!(isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep))) {
    throw new Error("Set CODEGRAPH_HOME to a data directory outside the project to use activity logging.")
  }
  const file = join(dir, projectKey(root) + ".jsonl")
  const existing = lstatSync(file, { throwIfNoEntry: false })
  if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("Expected an ordinary activity log file.")
  return file
}

function argsForLog(args: Fields) {
  const result: ActivityEntry["args"] = {}
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string") result[key] = short(value)
    else if (typeof value === "number" || typeof value === "boolean") result[key] = value
    else if (Array.isArray(value)) {
      result[key] = value.slice(0, MAX_IDS).map(item => short(key === "reads" ? item.id ?? item.file : item))
    }
  }
  return result
}

// Walk only the final page. Never search arbitrary strings such as source code for names.
const references = new Set(["id", "targets", "node", "from", "to", "before", "previousNow", "movedFrom", "reused"])
export function footprint(index: GraphIndex | undefined, answer: Fields) {
  const ids = new Set<string>(), files = new Set<string>()
  const visit = (key: string, value: unknown, parent?: Fields) => {
    if (key === "file" && parent?.type === "text" && typeof value === "string" && index?.fileByPath.has(value)) {
      files.add(value)
    } else if (typeof value === "string" && references.has(key)) {
      const node = index?.nodeById.get(value)
      if (node) { ids.add(node.id); files.add(node.file) }
      // A changes page can refer to an earlier node, even if the file is gone.
      // Do not mistake a file move's 'before' field or an entry point for a node.
      else if (key === "movedFrom" || (key === "before" && parent?.id) ||
        (key === "id" && parent?.status === "removed") ||
        (key === "from" && parent?.fromGone) || (key === "to" && parent?.toGone)) ids.add(value)
    } else if (Array.isArray(value)) {
      for (const item of value) visit(key, item)
    } else if (value && typeof value === "object") {
      for (const [k, item] of Object.entries(value)) visit(k, item, value as Fields)
    }
  }
  visit("", answer)
  if (Array.isArray(answer.groups) && Array.isArray(answer.files)) {
    for (const path of answer.files) if (typeof path === "string" && index?.fileByPath.has(path)) files.add(path)
  }
  let sourceBytes = 0
  for (const file of files) sourceBytes += index?.fileByPath.get(file)?.bytes ?? 0
  return { ids: [...ids].slice(0, MAX_IDS), idsTotal: ids.size, files: files.size, sourceBytes }
}

export function activityEntry(tool: string, args: Fields, targets: string[], index: GraphIndex | undefined,
  answer: Fields, bytes: number, ms: number): ActivityEntry {
  const now = new Date()
  // A literal query can itself contain a piece of source code.
  const text = tool === "find" && (args.mode === "text" || answer.mode === "text")
  const fallback = tool === "find" && args.queries && !args.mode && (answer.files || answer.error)
  const recorded = text || fallback ? { ...args, query: undefined, queries: undefined, ...(text && { mode: "text" }) } : args
  return {
    id: `${now.getTime()}-${process.pid}-${sequence++}`, at: now.toISOString(),
    tool, args: argsForLog(recorded), targets: targets.slice(0, MAX_IDS), v: String(answer.v ?? ""),
    ...footprint(index, answer), bytes, ms, ...(answer.error ? { error: true as const } : {}),
  }
}

const strings = (value: unknown) => Array.isArray(value) && value.every(s => typeof s === "string")
function valid(e: ActivityEntry): boolean {
  return !!e && [e.id, e.tool, e.at, e.v].every(s => typeof s === "string") && Number.isFinite(Date.parse(e.at))
    && strings(e.ids) && strings(e.targets) && [e.idsTotal, e.files, e.bytes, e.sourceBytes, e.ms].every(n => Number.isFinite(n) && n >= 0)
    && !!e.args && typeof e.args === "object" && !Array.isArray(e.args)
    && Object.values(e.args).every(v => ["string", "number", "boolean"].includes(typeof v) || strings(v))
}

export function readActivity(root: string, after?: string | null) {
  const file = activityFile(root)
  const entries: ActivityEntry[] = []
  let reset = true, text: string, firstId: string | undefined
  try { text = readFileSync(file, "utf8") }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entries, reset }
    throw error
  }
  for (const line of text.split("\n")) {
    if (!line) continue
    try {
      const entry = JSON.parse(line)
      if (!valid(entry)) continue
      firstId ??= entry.id
      if (entry.id === after) { entries.length = 0; reset = false }
      else entries.push(entry)
    } catch { /* a partial last write can be read on the next poll */ }
  }
  return { entries, reset, firstId }
}

export function appendActivity(root: string, entry: ActivityEntry) {
  const file = activityFile(root)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const fd = openSync(file, "a+", 0o600)
  try {
    // Keep the new record separate if a previous writer stopped midway through a line.
    const { size } = fstatSync(fd)
    const last = Buffer.alloc(1)
    if (size) readSync(fd, last, 0, 1, size - 1)
    const prefix = size && last[0] !== 10 ? "\n" : ""
    appendFileSync(fd, prefix + JSON.stringify(entry) + "\n")
    if (fstatSync(fd).size <= MAX_SIZE) return
  } finally { closeSync(fd) }
  const keep = readActivity(root).entries.slice(-300)
  const temp = file + "." + randomUUID()
  try {
    writeFileSync(temp, keep.map(e => JSON.stringify(e)).join("\n") + "\n", { flag: "wx", mode: 0o600 })
    renameSync(temp, file)
  } finally { rmSync(temp, { force: true }) }
}

export function clearActivity(root: string) { rmSync(activityFile(root), { force: true }) }
