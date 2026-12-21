import { statSync } from "node:fs"
import { join } from "node:path"
import { indexProject } from "../indexer/indexProject.js"
import type { Graph } from "../model.js"
import { earlierFromGit, type BaseWarning, type gitDifferences } from "./earlier.js"
import type { GitRepo } from "./git.js"

const LOCK_FILES = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "node_modules/.package-lock.json"]

function dependencyStamp(root: string): string {
  return LOCK_FILES.map(file => {
    const stat = statSync(join(root, file), { throwIfNoEntry: false })
    return stat ? `${stat.size}:${stat.mtimeMs}` : "-"
  }).join("|")
}

interface CachedCommit { graph: Graph; warnings: BaseWarning[]; stamp: string }

/** Shared by the browser and MCP. Retain two commit graphs and no working-tree overlays. */
export function commitCache(rootDir: string, ignore?: string[]) {
  const cache = new Map<string, CachedCommit>()

  return (graph: Graph, repo: GitRepo, commit: string, diff: ReturnType<typeof gitDifferences>): CachedCommit => {
    // Only the earlier indexing knows which changed paths outside the project the compiler actually used.
    const stamp = dependencyStamp(rootDir) + "|" + diff.outsideKey
    let entry = cache.get(commit)
    if (!entry || entry.stamp !== stamp) {
      const earlier = earlierFromGit(rootDir, repo, commit, { current: graph, ignore }, diff)
      // The CLI indexes immediately before comparing. Here an edit can be reverted
      // between Refresh and this request, so a clean tree need not match our graph.
      const committed = earlier.graph === graph ? indexProject(rootDir, { view: earlier.view, ignore }) : earlier.graph
      // The view depends on the working tree and must not outlive the request.
      entry = { graph: committed, warnings: earlier.warnings.filter(w => w.kind !== "settings-differ"), stamp }
    }
    cache.delete(commit)
    cache.set(commit, entry)
    if (cache.size > 2) cache.delete(cache.keys().next().value!)
    return diff.settings ? { ...entry, warnings: [diff.settings, ...entry.warnings] } : entry
  }
}
