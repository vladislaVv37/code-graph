import { realpathSync } from "node:fs"
import { resolve } from "node:path"
import { analysisWarnings } from "../core/graph/diagnostics.js"
import type { GraphIndex } from "../core/graph/index.js"
import { resolveQuery, search } from "../core/graph/search.js"
import { readNodeSource } from "../core/source.js"
import { activityEntry, appendActivity } from "./activity.js"
import { changesAnswer, find, functionAnswer, hit, overview, radiusAnswer, trailAnswer } from "./answers.js"
import { comparisons } from "./compare.js"
import type { Redirect, Reuse } from "./history.js"
import { LiveIndex, type ProjectOptions, type Version } from "./live.js"
import { checkTargetCursor, page, type Fields } from "./page.js"
import { short, ToolProblem } from "./problem.js"
import { validate, validLiteral, wantsCode, type ToolCall, type ToolName } from "./schema.js"
import { projectPath, sourcePath, textSearch } from "./text.js"

export interface ToolOptions extends ProjectOptions { activity?: boolean }

function source(index: GraphIndex, root: string, id: string) {
  const file = index.nodeById.get(id)!.file
  sourcePath(realpathSync.native(root), index.fileByPath.get(file)!)
  return readNodeSource(index.graph, root, id)
}

function headerFor({ v, index, rebuilt, unsettled }: Version): Fields {
  const warnings = analysisWarnings(index.graph)
  return {
    v, rebuilt, unsettled, ...(unsettled && { retry: "Files kept changing during indexing. Repeat this call." }),
    ...(warnings.length && { analysisWarnings: warnings.slice(0, 3).map(short), warningCount: warnings.length }),
  }
}

function failure(error: unknown, header: Fields, args: Fields, root: string) {
  const raw = error instanceof Error ? error.message : String(error)
  const path = resolve(root)
  const message = raw.startsWith("Directory not found: ") ? "Project directory not found. Check the folder passed to codegraph mcp."
    : raw.replaceAll(path, "<project>").replaceAll(path.replaceAll("\\", "/"), "<project>")
  const details = error instanceof ToolProblem ? error.details : {}
  const { candidates, ...other } = details
  const info = { ...header, error: short(message), ...other }
  return Array.isArray(candidates) ? page("find", { max_bytes: args.max_bytes as number | undefined }, info, { candidates }) : info
}

/** Prepare the actual JSON first. Only acknowledge notices and record activity for calls the client still wants. */
export class ProjectTools {
  private compare: ReturnType<typeof comparisons>

  constructor(private options: ToolOptions, private live = new LiveIndex(options)) {
    this.compare = comparisons(options.root, options.ignore)
  }

  prepare(name: ToolName, input: unknown) {
    const start = performance.now()
    let args: Fields = {}, header: Fields = { v: null }, answer: Fields
    let version: Version | undefined
    const targets = new Set<string>()
    let acknowledge: string[] = []
    try {
      const call = validate(name, input)
      args = call.args
      version = this.live.read()
      header = headerFor(version)
      if (call.name === "blast_radius" || call.name === "trail") checkTargetCursor(call.name, call.args, version.v)
      const moves: Redirect[] = [], reused: Reuse[] = []
      answer = this.answer(call, version, header, targets, moves, reused)
      const shown = call.name === "blast_radius" ? new Set(answer.targets as string[]) : targets
      acknowledge = reused.filter(r => shown.has(r.id)).map(r => r.id)
    } catch (error) {
      if (!(error instanceof ToolProblem)) this.options.log?.(String(error))
      if (error instanceof ToolProblem && error.acknowledge) acknowledge.push(error.acknowledge)
      answer = failure(error, header, args, this.options.root)
    }
    const text = JSON.stringify(answer)
    const ms = Math.round(performance.now() - start)
    const delivered = () => {
      if (version) this.live.delivered(version, acknowledge)
      if (!this.options.activity) return
      try {
        const entry = activityEntry(name, args, [...targets], version?.index, answer, Buffer.byteLength(text), ms)
        appendActivity(this.options.root, entry)
      } catch (error) { this.options.log?.(`Activity could not be recorded. ${error}`) }
    }
    return { text, isError: !!answer.error, delivered }
  }

  private answer(call: ToolCall, version: Version, header: Fields, targets: Set<string>, moves: Redirect[], reused: Reuse[]): Fields {
    const { index } = version
    const select = (query: string, mode?: "id" | "start") => {
      const { id, move, reuse } = this.live.history.resolve(index, query)
      const result = mode === "id" && !index.nodeById.has(id)
        ? { status: "not-found" as const } : resolveQuery(index, id, { keepEntry: mode === "start" })
      if (result.status === "not-found") {
        throw new ToolProblem(`No match for "${short(query)}". Use find to look up an id.`,
          { candidates: search(index, query, 5).map(h => hit(index, h)) })
      }
      if (result.status === "ambiguous") {
        throw new ToolProblem(`"${short(query)}" matches multiple targets. Choose an id.`,
          { candidates: result.candidates.slice(0, 20).map(h => hit(index, h)), total: result.candidates.length })
      }
      for (const target of result.targets) targets.add(target)
      if (move) moves.push(move)
      if (reuse) reused.push(reuse)
      return result
    }
    const notices = () => {
      if (moves.length === 1 && !reused.length) return { ...header, movedFrom: moves[0].movedFrom, note: moves[0].note }
      if (!moves.length && reused.length === 1) return { ...header, reused: reused[0].previousNow, note: reused[0].note }
      if (!moves.length && !reused.length) return header
      return { ...header, redirects: moves, reused, note: "Some ids have changed since the last build. Check the current targets." }
    }
    switch (call.name) {
      case "overview": return overview(index, call.args, header)
      case "find": {
        const args = call.args
        if (args.mode === "text" || args.cursor !== undefined) return textSearch(version, this.options.root, args, header)
        const hits = find(index, args, header)
        if (args.mode === "symbol" || hits.total || !validLiteral(args.query)) return hits
        const locations = textSearch(version, this.options.root, args, header)
        return locations.total ? locations : hits
      }
      case "blast_radius": {
        const { target } = call.args
        for (const query of new Set(Array.isArray(target) ? target : [target])) select(query)
        if (moves.length > 1 || (reused.length && (targets.size > 1 || moves.length))) {
          return radiusAnswer(index, [...targets], call.args, header, { moves, reused })
        }
        return radiusAnswer(index, [...targets], call.args, notices())
      }
      case "function": {
        const args = call.args
        let id: string
        if (args.file !== undefined) {
          const file = projectPath(args.file)
          if (!index.fileByPath.has(file)) throw new ToolProblem("Use an indexed project-relative file path from find.")
          id = file + "#<module>"
          targets.add(id)
        } else id = select(args.id!, "id").targets[0]
        return functionAnswer(index, id, args, notices(), wantsCode(args) ? source(index, this.options.root, id) : undefined)
      }
      case "trail": {
        const start = select(call.args.from, "start")
        const end = call.args.to && call.args.to !== call.args.from ? select(call.args.to).targets
          : call.args.to ? start.targets : undefined
        return trailAnswer(index, { nodes: start.targets, entryPoint: start.entryPoint }, end, call.args, notices())
      }
      case "changes": return changesAnswer(this.compare(index.graph, this.live.session, call.args.base), call.args, header)
    }
  }
}
