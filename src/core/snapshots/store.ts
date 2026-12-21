import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { byCode } from "../graph/index.js"
import type { Graph } from "../model.js"

export const SNAPSHOT_LIMIT = 20
export interface SnapshotInfo { id: string; name: string; savedAt: string }   // id: the file name without ".json.gz"; savedAt: ISO 8601

export class SnapshotError extends Error {
  constructor(readonly code: "bad-name" | "name-taken" | "unreadable", readonly snapshot: string) {
    super(code)
  }
}

export function dataDir(env = process.env, platform = process.platform, home = homedir()): string {
  if (env.CODEGRAPH_HOME) return env.CODEGRAPH_HOME
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "codegraph")
  if (platform === "darwin") return join(home, "Library", "Application Support", "codegraph")
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "codegraph")
}

export function projectKey(rootDir: string): string {
  const path = realpathSync.native(resolve(rootDir)).replace(/\\/g, "/")
  const stem = basename(path).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40)
  const key = createHash("sha1").update(path).digest("hex").slice(0, 12)
  return stem + "-" + key
}

export function snapshotDir(rootDir: string): string {
  return join(dataDir(), "snapshots", projectKey(rootDir))
}

export function isSnapshotName(name: string): boolean {
  return /^[A-Za-z0-9._-]{1,40}$/.test(name)
}

const fileOf = (dir: string, info: SnapshotInfo) => join(dir, info.id + ".json.gz")

/** Listing needs no decompression. Only completed files with a valid id are managed here. */
export function listSnapshots(rootDir: string): SnapshotInfo[] {
  const dir = snapshotDir(rootDir)
  const result: SnapshotInfo[] = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const match = /^(\d{13})-(.+)\.json\.gz$/.exec(entry.name)
      if (!match || !isSnapshotName(match[2])) continue
      result.push({ id: entry.name.slice(0, -8), name: match[2], savedAt: new Date(Number(match[1])).toISOString() })
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new SnapshotError("unreadable", dir)
  }
  return result.sort((a, b) => byCode(b.id, a.id))
}

function localName(time: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return [time.getFullYear(), pad(time.getMonth() + 1), pad(time.getDate())].join("-") + "_"
    + [time.getHours(), time.getMinutes(), time.getSeconds()].map(pad).join("-")
}

export function saveSnapshot(rootDir: string, graph: Graph, name?: string): SnapshotInfo {
  if (name !== undefined && !isSnapshotName(name)) throw new SnapshotError("bad-name", name)
  const dir = snapshotDir(rootDir)
  const existing = listSnapshots(rootDir)
  const names = new Set(existing.map(s => s.name))
  if (name !== undefined && names.has(name)) throw new SnapshotError("name-taken", name)
  const now = new Date()
  const stem = name ?? localName(now)
  let chosen = stem
  for (let i = 2; names.has(chosen); i++) chosen = stem + "-" + i
  // Saves can share a millisecond. Keep chronological order even when the names sort differently.
  const ms = Math.max(now.getTime(), existing.length ? Date.parse(existing[0].savedAt) + 1 : 0)
  const info = { id: String(ms).padStart(13, "0") + "-" + chosen, name: chosen, savedAt: new Date(ms).toISOString() }
  const temp = join(dir, randomUUID() + ".tmp")
  try {
    mkdirSync(dir, { recursive: true })
    const data = JSON.stringify({ snapshot: 1, name: chosen, savedAt: info.savedAt, graph })
    writeFileSync(temp, gzipSync(data), { flag: "wx", mode: 0o600 })
    renameSync(temp, fileOf(dir, info))
    for (const old of existing.slice(SNAPSHOT_LIMIT - 1)) rmSync(fileOf(dir, old), { force: true })
  } catch {
    rmSync(temp, { force: true })
    throw new SnapshotError("unreadable", chosen)
  }
  return info
}

export function readSnapshot(rootDir: string, idOrName: string): { info: SnapshotInfo; graph: Graph } | null {
  const snapshots = listSnapshots(rootDir)
  const info = snapshots.find(s => s.id === idOrName) ?? snapshots.find(s => s.name === idOrName)
  if (!info) return null
  try {
    const contents = JSON.parse(gunzipSync(readFileSync(fileOf(snapshotDir(rootDir), info))).toString())
    const graph = contents.graph
    if (contents.snapshot === 1 && contents.name === info.name && contents.savedAt === info.savedAt
      && typeof graph?.schemaVersion === "number" && Array.isArray(graph.nodes) && Array.isArray(graph.edges)
      && Array.isArray(graph.files)) return { info, graph }
  } catch {
    // A damaged envelope or gzip has the same result as an unreadable file.
  }
  throw new SnapshotError("unreadable", idOrName)
}

export function deleteSnapshot(rootDir: string, name: string): boolean {
  const info = listSnapshots(rootDir).find(s => s.name === name)
  if (!info) return false
  rmSync(fileOf(snapshotDir(rootDir), info))
  return true
}

export function deleteAllSnapshots(rootDir: string): number {
  const dir = snapshotDir(rootDir)
  const entries = listSnapshots(rootDir)
  for (const info of entries) rmSync(fileOf(dir, info))
  return entries.length
}
