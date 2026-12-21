import { messages as m } from "../../i18n/index.js"
import type { Graph, IndexStats, SyntaxIssue } from "../model.js"

export const syntaxText = (issue: SyntaxIssue) =>
  m.diagnostics.syntaxAt(issue.file, issue.line, issue.column, issue.code, issue.message)

export function missingImportText({ file, line, specifier }: IndexStats["unresolvedImports"][number]): string {
  return `${file}${line === undefined ? "" : ":" + line}: ${specifier}`
}

export function scanWarnings(stats: IndexStats): string[] {
  return [
    ...(stats.unmatchedIgnore ?? []).map(m.diagnostics.ignore),
    ...(stats.profileFolders ?? []).map(m.diagnostics.profile),
  ]
}

/** Short warnings for queries and comparisons. The graph holds the full list even when the output is bounded. */
export function analysisWarnings(graph: Graph, earlier = false): string[] {
  const syntax = graph.stats.syntaxErrors ?? []
  const limit = 5
  const warnings = syntax.slice(0, limit).map(e => m.diagnostics.incomplete(syntaxText(e), earlier))
  if (syntax.length > limit) warnings.push(m.diagnostics.more(syntax.length - limit))
  if (!earlier) {
    warnings.push(...scanWarnings(graph.stats))
    const skipped = graph.skipped
    if (skipped.length) {
      const sample = skipped.slice(0, limit).map(f => m.diagnostics.skipped(f.path, f.reason))
      warnings.push(m.diagnostics.incomplete(m.stat.skippedFiles + " " + skipped.length + " — " + sample.join(", "), false))
    }
  }
  return warnings
}
