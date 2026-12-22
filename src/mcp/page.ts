import { createHash } from "node:crypto"
import { ToolProblem } from "./problem.js"

export const DEFAULT_BYTES = 16_000
export const MIN_BYTES = 2_000
export const MAX_BYTES = 48_000
export type Fields = Record<string, unknown>
export type Lists = Record<string, readonly unknown[]>
export interface PageOptions { cursor?: string; max_bytes?: number }

/** Bind the offset to this request, including the selected base when HEAD or a snapshot can change independently. */
function cursorFor(key: string, offset: number) {
  const bytes = Buffer.alloc(20)
  bytes.writeUInt32BE(offset)
  createHash("sha256").update(key).update(String(offset)).digest().copy(bytes, 4, 0, 16)
  return bytes.toString("base64url")
}

function cursorKey(tool: string, { cursor, ...params }: PageOptions, v: unknown, base?: string) {
  return JSON.stringify([v, tool, Object.entries(params).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), base])
}

function readCursor(cursor: string, key: string, total = Infinity) {
  const bytes = Buffer.from(cursor, "base64url")
  const offset = bytes.length === 20 ? bytes.readUInt32BE() : 0
  if (!offset || offset >= total || cursorFor(key, offset) !== cursor) {
    throw new ToolProblem("The cursor is invalid or out of date. Repeat the call without cursor.")
  }
  return offset
}

/** Check before looking up names, which may have disappeared since the previous page. */
export function checkTargetCursor(tool: "blast_radius" | "trail", args: PageOptions, v: string) {
  if (args.cursor !== undefined) readCursor(args.cursor, cursorKey(tool, args, v))
}

/** Count every matching line but materialize only the requested window, even for a very common literal. */
export function textPage(args: PageOptions & { limit?: number }, header: Fields,
  collect: (start: number, limit: number) => { total: number; results: unknown[] }): Fields {
  const key = cursorKey("find:text", args, header.v)
  const start = args.cursor === undefined ? 0 : readCursor(args.cursor, key)
  const { total, results } = collect(start, args.limit ?? 20)
  if (start && start >= total) throw new ToolProblem("The cursor is out of date. Repeat the call without cursor.")
  const info = { ...header, mode: "text", total }
  const envelope = { ...info, results: [], remaining: { results: total }, nextCursor: cursorFor(key, 0) }
  let free = (args.max_bytes ?? DEFAULT_BYTES) - Buffer.byteLength(JSON.stringify(envelope))
  let count = 0
  for (const result of results) {
    free -= Buffer.byteLength(JSON.stringify(result)) + (count ? 1 : 0)
    if (free < 0 && count) break
    count++
  }
  const next = start + count
  return { ...info, results: results.slice(0, count),
    ...(next < total && { nextCursor: cursorFor(key, next), remaining: { results: total - next } }) }
}

/** Measure the empty arrays and the largest footer once, then charge each item its own UTF-8 size. */
export function page(tool: string, args: PageOptions, header: Fields, lists: Lists, base?: string): Fields {
  const { cursor } = args
  const key = cursorKey(tool, args, header.v, base)
  const total = Object.values(lists).reduce((n, items) => n + items.length, 0)
  const start = cursor === undefined ? 0 : readCursor(cursor, key, total)
  const paged = tool !== "find" && tool !== "function"
  const result: Fields = { ...header }
  const remaining: Record<string, number> = {}
  const chunks: Record<string, unknown[]> = {}
  let skip = start
  for (const [name, items] of Object.entries(lists)) {
    result[name] = chunks[name] = []
    const skipped = Math.min(items.length, skip)
    remaining[name] = items.length - skipped
    skip -= skipped
  }
  const max = args.max_bytes ?? DEFAULT_BYTES
  let free = max - Buffer.byteLength(JSON.stringify({ ...result, remaining, ...(paged && { nextCursor: cursorFor(key, 0) }) }))
  let next = start
  outer: for (const [name, items] of Object.entries(lists)) {
    const chunk = chunks[name]
    for (let i = items.length - remaining[name]; i < items.length; i++) {
      const cost = Buffer.byteLength(JSON.stringify(items[i])) + (chunk.length ? 1 : 0)
      if (cost > free && next > start) break outer
      chunk.push(items[i])
      remaining[name]--
      next++
      free -= cost
    }
  }
  if (next < total) {
    result.remaining = remaining
    if (paged) result.nextCursor = cursorFor(key, next)
  }
  return result
}
