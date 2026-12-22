import type { GraphIndex } from "../core/graph/index.js"
import { search } from "../core/graph/search.js"
import type { SearchHit } from "../core/model.js"
import { candidate, namesakes } from "./history.js"
import type { Version } from "./live.js"
import { DEFAULT_BYTES, findCursor, fitItems, jsonBytes, page, type Fields } from "./page.js"
import { short, ToolProblem } from "./problem.js"
import { validLiteral, type Args } from "./schema.js"
import { collectText, type TextHit, type TextWindow } from "./text.js"

export const hit = (index: GraphIndex, h: SearchHit) => {
  const n = h.type === "node" && index.nodeById.get(h.id)
  if (n) return { type: h.type, ...candidate(n) }
  if (h.type === "file") return { type: h.type, id: h.id }
  return { ...h, label: short(h.label) }
}

interface Window {
  start: number
  total: number
  results: (ReturnType<typeof hit> | TextHit)[]
  literal?: boolean
}

export function find(version: Version, root: string, args: Args<"find">, header: Fields): Fields {
  const { index } = version
  const queries = args.queries ?? [args.query!]
  const cursor = findCursor(args, header.v)
  const limit = args.limit ?? 20
  const literals: TextWindow[] = []
  const windows = queries.map((query, i): Window => {
    // Visit terms in rounds. A cursor partway through a round has already consumed the earlier terms.
    const start = Math.floor(cursor.start / queries.length) + Number(i < cursor.start % queries.length)
    const text = args.mode === "text" || (!args.queries && args.cursor !== undefined)
    const hits = text ? [] : search(index, query, Infinity)
    if (text || (!hits.length && !args.mode && validLiteral(query))) {
      const term = { query, start, total: 0, results: [], literal: true }
      literals.push(term)
      return term
    }
    return { start, total: hits.length, results: hits.slice(start, start + limit).map(h => hit(index, h)) }
  })
  if (literals.length) collectText(version, root, args, literals)

  // Keep the original single-symbol shape, including a miss with no fallback locations.
  const first = windows[0]
  if (!args.queries && !args.cursor && (!first.literal || (!args.mode && !first.total))) {
    const sameName = namesakes(index, first.results.flatMap(h => h.type === "node" ? [h.id] : []))
    return page("find", { max_bytes: args.max_bytes }, { ...header, total: first.total },
      { results: first.results, ...(sameName.length && { sameName }) })
  }

  return findPage(index, args, header, windows, cursor)
}

function findPage(index: GraphIndex, args: Args<"find">, header: Fields, windows: Window[], cursor: ReturnType<typeof findCursor>) {
  const paths: string[] = []
  const fileIds = new Map<string, number>()
  const groups = windows.map(({ total, literal }) => ({
    ...(literal && total && !args.mode && { mode: "text" }), total, results: [] as unknown[],
  }))
  const info: Fields = args.queries
    ? { ...header, ...(args.mode === "text" && { mode: "text" }),
        ...((args.mode === "text" || windows.some(g => g.literal && g.total)) && { files: paths }), groups }
    : { ...header, mode: "text", ...groups[0] }
  const total = windows.reduce((sum, w) => sum + Math.max(0, w.total - w.start), 0)
  if (cursor.start && !total) throw new ToolProblem("The cursor is out of date. Repeat the call without cursor.")
  const budget = args.max_bytes ?? DEFAULT_BYTES
  const reserve = windows.some(w => !w.literal && w.results.length) ? { sameNameTotal: index.graph.nodes.length, sameName: [] } : {}
  let free = budget - jsonBytes({ ...info, ...reserve, remaining: { results: total }, nextCursor: cursor.at(0) })
  const ids: string[] = []
  let left = total, slot = cursor.start
  const end = cursor.start + (args.limit ?? 20) * groups.length
  for (; slot < end && left; slot++) {
    const i = slot % groups.length
    const output = groups[i].results
    const item = windows[i].results[output.length]
    if (!item) continue
    let row: unknown = item
    let path: string | undefined
    if (args.queries && item.type === "text") {
      const file = fileIds.get(item.file)
      if (!file) path = item.file
      row = { file: file ?? paths.length + 1, line: item.line, column: item.column, text: item.text }
    }
    const cost = jsonBytes(row) + (output.length ? 1 : 0) + (path ? jsonBytes(path) + (paths.length ? 1 : 0) : 0)
    if (cost > free && left < total) break
    if (path) {
      paths.push(path)
      fileIds.set(path, paths.length)
    }
    if (item.type === "node") ids.push(item.id)
    output.push(row)
    free -= cost
    left--
  }
  if (left) {
    info.remaining = { results: left }
    info.nextCursor = cursor.at(slot)
  }

  // Show duplicate declarations only for symbols actually returned on this page.
  const sameName = namesakes(index, ids)
  if (sameName.length) {
    info.sameNameTotal = sameName.length
    info.sameName = fitItems(sameName, budget - jsonBytes({ ...info, sameName: [] }))
  }
  return info
}
