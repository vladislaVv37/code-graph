import { realpathSync } from "node:fs"
import type { GraphIndex } from "../core/graph/index.js"
import { decodeText, sourceLineBreak } from "../core/view/disk.js"
import { namesakes } from "./history.js"
import { DEFAULT_BYTES, fitItems, jsonBytes, type Fields, type Lists } from "./page.js"
import { ToolProblem } from "./problem.js"
import type { Args, ReadSpec } from "./schema.js"
import { verifiedBytes } from "./text.js"

type Options = Args<"function">
interface Start { id: string; file?: string; fromLine: number }
export interface SourceSpan extends Start { end: number; lines: string[] }
interface Part extends Start { code: string; toLine?: number; truncated: boolean; nextLine?: number }

/** Share decoded lines only within this call. Every file must still match the current graph. */
export function readSources(index: GraphIndex, root: string, args: Options, resolve: (spec: ReadSpec) => string) {
  const physicalRoot = realpathSync.native(root)
  const files = new Map<string, string[]>()
  return (args.reads ?? [args]).map((spec, i): SourceSpan => {
    try {
      const id = resolve(spec)
      const { file, startLine, endLine } = index.nodeById.get(id)!
      const fromLine = spec.from_line ?? startLine
      if (fromLine < startLine || fromLine > endLine) {
        throw new ToolProblem(`from_line must be between ${startLine} and ${endLine}. Use file to read outside a node.`)
      }
      const end = Math.min(endLine, spec.to_line ?? endLine)
      if (end < fromLine) throw new ToolProblem("to_line must be at least the first source line.")
      let lines = files.get(file)
      if (!lines) {
        lines = decodeText(verifiedBytes(physicalRoot, index.fileByPath.get(file)!)).split(sourceLineBreak)
        files.set(file, lines)
      }
      return { id, ...(spec.file && { file }), fromLine, end, lines }
    } catch (error) {
      if (!args.reads || !(error instanceof ToolProblem)) throw error
      throw new ToolProblem(`reads[${i}]. ${error.message}`, error.details, error.acknowledge)
    }
  })
}

/** Give each span one whole line per round. A blocked line cannot fit later in this reply. */
function takeLines(spans: SourceSpan[], args: Options, room: number): Part[] {
  const raw = args.format === "source"
  const numbered = args.numbered ?? raw
  const chunks = spans.map(() => [] as string[])
  const active = new Set(spans.keys())
  let left = args.max_lines ?? 120
  while (left && active.size) {
    for (const i of active) {
      const { lines, fromLine, end } = spans[i]
      const number = fromLine + chunks[i].length
      const line = lines[number - 1]
      const row = numbered ? number + (raw ? " " : ": ") + line : line
      const bytes = raw ? Buffer.byteLength(row) + Number(number > fromLine)
        : jsonBytes(row) - 2 + (number > fromLine ? 2 : 0)
      if (bytes > room) { active.delete(i); continue }
      chunks[i].push(row)
      room -= bytes
      if (number === end) active.delete(i)
      left--
      if (!left) break
    }
  }
  if (chunks.every(lines => !lines.length)) {
    throw new ToolProblem(`Source line ${spans[0].fromLine} is too long to fit. Increase max_bytes or skip the line.`)
  }
  return spans.map(({ end, lines, ...start }, i) => {
    const next = start.fromLine + chunks[i].length
    const truncated = next <= end
    return { ...start, code: chunks[i].join("\n"), ...(chunks[i].length && { toLine: next - 1 }),
      truncated, ...(truncated && { nextLine: next }) }
  })
}

/** Keep the established single JSON reply, including optional links. */
export function codeLines(source: SourceSpan, args: Options, info: Fields, lists: Lists) {
  const envelope = { ...info, code: "", fromLine: source.fromLine, truncated: true, nextLine: source.end }
  let room = (args.max_bytes ?? DEFAULT_BYTES) - jsonBytes(envelope)
  if (Object.keys(lists).length) room -= 640
  const [{ code, fromLine, truncated, nextLine }] = takeLines([source], args, room)
  return { code, fromLine, truncated, nextLine }
}

/** One MCP text block. The line bounds distinguish source, including blank lines, from the next header. */
export function sourceText({ reads, ...header }: Fields) {
  const parts = reads as Part[]
  const rows = [JSON.stringify({ ...header, count: parts.length })]
  for (const { code, id, file, ...range } of parts) {
    rows.push(JSON.stringify({ ...(file ? { file } : { id }), ...range }))
    if (range.toLine !== undefined) rows.push(code)
  }
  return rows.join("\n")
}

export function readsAnswer(index: GraphIndex, spans: SourceSpan[], args: Options, header: Fields): Fields {
  const sameName = namesakes(index, spans.map(s => s.id))
  const info: Fields = { ...header, ...(sameName.length && { sameNameTotal: sameName.length, sameName: [] }) }
  // Reserve the largest headers, including line bounds and a continuation for every span.
  const reads = spans.map(({ lines, end, ...start }) => ({ ...start, code: "", toLine: end, truncated: true, nextLine: end }))
  const encode = args.format === "source" ? sourceText : JSON.stringify
  const max = args.max_bytes ?? DEFAULT_BYTES
  const room = max - Buffer.byteLength(encode({ ...info, reads }))
  if (room < 0) throw new ToolProblem("Source headers exceed max_bytes. Raise the budget or request fewer ranges.")
  const parts = takeLines(spans, args, room)
  const result: Fields = { ...info, reads: parts }
  if (sameName.length) result.sameName = fitItems(sameName.slice(0, 20), max - Buffer.byteLength(encode(result)))
  return result
}
