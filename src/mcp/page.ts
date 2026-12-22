import { createHash } from "node:crypto"
import { ToolProblem } from "./problem.js"

export const DEFAULT_BYTES = 16_000
export const MIN_BYTES = 2_000
export const MAX_BYTES = 48_000
export type Fields = Record<string, unknown>
export type Lists = Record<string, readonly unknown[]>
export interface PageOptions { cursor?: string; max_bytes?: number }

export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** Fill an optional array whose brackets and total are already in the reply. */
export function fitItems<T>(items: readonly T[], room: number) {
  const shown: T[] = []
  for (const item of items) {
    room -= jsonBytes(item) + (shown.length ? 1 : 0)
    if (room < 0) break
    shown.push(item)
  }
  return shown
}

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

export function findCursor(args: PageOptions & { queries?: string[] }, v: unknown) {
  const key = cursorKey(args.queries ? "find:groups" : "find:text", args, v)
  return {
    start: args.cursor === undefined ? 0 : readCursor(args.cursor, key),
    at: (offset: number) => cursorFor(key, offset),
  }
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
  let free = max - jsonBytes({ ...result, remaining, ...(paged && { nextCursor: cursorFor(key, 0) }) })
  let next = start
  outer: for (const [name, items] of Object.entries(lists)) {
    const chunk = chunks[name]
    for (let i = items.length - remaining[name]; i < items.length; i++) {
      const cost = jsonBytes(items[i]) + (chunk.length ? 1 : 0)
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
