import { BaseError, baseErrorText, comparisonBases, loadBase, resolveBaseArg, warningTexts, type BaseContext } from "../core/bases.js"
import { parseBaseId } from "../core/changes/baseId.js"
import { buildReport } from "../core/changes/report.js"
import { commitCache } from "../core/git/cache.js"
import { gitDifferences } from "../core/git/earlier.js"
import { resolveCommit } from "../core/git/git.js"
import { readLayerRules } from "../core/indexer/projectConfig.js"
import { listSnapshots, SnapshotError } from "../core/snapshots/store.js"
import { diskView } from "../core/view/disk.js"
import { messages } from "../i18n/index.js"
import { ToolProblem } from "./problem.js"

export function comparisons(root: string, ignore?: string[]) {
  const cached = commitCache(root, ignore)
  return (current: BaseContext["current"], session: BaseContext["session"], base?: string) => {
    const unavailable = () => new ToolProblem("Choose a Git revision, snapshot:<name> or session.",
      { snapshots: listSnapshots(root).slice(0, 20).map(s => s.name) })
    try {
      const rules = readLayerRules(diskView(root))
      const explicit = base === undefined ? null : base === "session" ? base : resolveBaseArg(root, base)
      const available = !explicit || explicit.startsWith("git:") ? comparisonBases(root, session) : null
      const id = explicit ?? available?.choices.default
      const ref = id && parseBaseId(id)
      if (!id || !ref || ref.kind === "file") throw unavailable()
      if (ref.kind === "git") {
        const git = available?.git
        if (!git) throw unavailable()
        const commit = git.recent.find(c => c.hash === ref.commit) ?? resolveCommit(git.repo, ref.commit)
        if (!commit) throw unavailable()
        const info = available.choices.options.find(o => o.id === id)?.info
          ?? { kind: "git" as const, commit: commit.hash, label: commit.hash.slice(0, 7), subject: commit.subject }
        const before = cached(current, git.repo, commit.hash, gitDifferences(root, git.repo, commit.hash, git))
        return buildReport(before.graph, current, rules, info, warningTexts(before.warnings, messages))
      }
      const before = loadBase(root, id, { current, ignore, session })
      return buildReport(before.graph, current, rules, before.info)
    } catch (error) {
      if (error instanceof BaseError) {
        if (error.code === "not-found") throw unavailable()
        throw new ToolProblem(baseErrorText(error, messages))
      }
      if (error instanceof SnapshotError) throw new ToolProblem(messages.changes.unreadable(error.snapshot))
      throw error
    }
  }
}
