import { readFileSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { messages, type Messages } from "../i18n/index.js"
import { baseId, parseBaseId } from "./changes/baseId.js"
import { mismatch, type Mismatch } from "./changes/mismatch.js"
import { gitBases, type GitBases } from "./git/bases.js"
import { earlierFromGit, gitDifferences, type BaseWarning } from "./git/earlier.js"
import { findRepo, resolveCommit, type Commit } from "./git/git.js"
import type { EntryPointDetector } from "./indexer/entrypoints/types.js"
import type { BaseInfo, BaseOption, Bases, Graph } from "./model.js"
import { listSnapshots, readSnapshot } from "./snapshots/store.js"
import type { ProjectView } from "./view/types.js"

export class BaseError extends Error {
  constructor(readonly code: "not-found" | "not-comparable", readonly base: string, readonly mismatch?: Mismatch) {
    super(code)
  }
}

export interface LoadedBase { info: BaseInfo; graph: Graph; view: ProjectView | null; warnings: BaseWarning[] }   // view: only for a commit
export interface BaseContext { current: Graph; ignore?: string[]; detectors?: EntryPointDetector[]; session?: { graph: Graph; startedAt: string } }

function commitInfo(commit: Commit, git: GitBases | null): BaseInfo {
  const label = git?.head.hash === commit.hash ? "HEAD"
    : git?.branchPoint?.hash === commit.hash && git.mainBranch ? messages.changes.branchPoint(git.mainBranch)
    : commit.hash.slice(0, 7) + " " + commit.subject
  const why = git?.default?.commit.hash === commit.hash ? git.default.why : undefined
  return { kind: "git", commit: commit.hash, label, subject: commit.subject, ...(why && { why }) }
}

export function listBases(rootDir: string, session?: { startedAt: string }): Bases {
  return comparisonBases(rootDir, session).choices
}

/** Keep the Git reads for the rest of this request, separate from the public choices. */
export function comparisonBases(rootDir: string, session?: { startedAt: string }) {
  const options = new Map<string, BaseOption>()
  const add = (info: BaseInfo) => {
    const id = baseId(info)
    if (!options.has(id)) options.set(id, { id, info })
  }
  const git = gitBases(rootDir)
  if (git) {
    add(commitInfo(git.head, git))
    if (git.branchPoint) add(commitInfo(git.branchPoint, git))
    for (const commit of git.recent) add(commitInfo(commit, git))
    // On a merge the first parent can fall outside the recent log window.
    if (git.default) add(commitInfo(git.default.commit, git))
  }
  for (const snapshot of listSnapshots(rootDir)) add({ kind: "snapshot", ...snapshot })
  if (session) add({ kind: "session", startedAt: session.startedAt })
  const list = [...options.values()]
  const chosen = git ? (list.find(o => o.info.kind === "git" && o.info.why) ?? null) : list[0]
  return { choices: { options: list, default: chosen?.id ?? null }, git }
}

/** Git may know the repository before it has any commit we can offer. */
export function noBaseWarnings(rootDir: string, bases: Bases | null): string[] {
  return bases?.options.length === 0 && findRepo(rootDir) ? [messages.changes.noCommit] : []
}

function comparable(info: BaseInfo, graph: Graph, current: Graph): LoadedBase {
  const id = baseId(info)
  if (!graph || typeof graph.schemaVersion !== "number") throw new BaseError("not-found", id)
  if (graph.schemaVersion === current.schemaVersion && (!graph.tool || !Array.isArray(graph.analysis?.ignore)
    || !Array.isArray(graph.analysis?.detectors) || !Array.isArray(graph.files) || !Array.isArray(graph.nodes)
    || !Array.isArray(graph.edges) || !Array.isArray(graph.entryPoints) || !Array.isArray(graph.skipped)
    || !Array.isArray(graph.imports) || !Array.isArray(graph.packageImports))) throw new BaseError("not-found", id)
  const difference = mismatch(graph, current)
  if (difference) throw new BaseError("not-comparable", id, difference)
  return { info, graph, view: null, warnings: [] }
}

export function loadBase(rootDir: string, id: string, context: BaseContext, known?: GitBases | null): LoadedBase {
  const ref = parseBaseId(id)
  switch (ref?.kind) {
    case "git": {
      const git = known ?? gitBases(rootDir)
      const commit = git && (git.recent.find(c => c.hash === ref.commit) ?? resolveCommit(git.repo, ref.commit))
      if (!git || !commit) break
      const diff = gitDifferences(rootDir, git.repo, commit.hash, git)
      return { info: commitInfo(commit, git), ...earlierFromGit(rootDir, git.repo, commit.hash, context, diff) }
    }
    case "snapshot": {
      const snapshot = readSnapshot(rootDir, ref.id)
      if (!snapshot || snapshot.info.id !== ref.id) break
      return comparable({ kind: "snapshot", ...snapshot.info }, snapshot.graph, context.current)
    }
    case "session":
      if (!context.session) break
      return { info: { kind: "session", startedAt: context.session.startedAt }, graph: context.session.graph, view: null, warnings: [] }
    case "file": {
      let graph: Graph
      try {
        graph = JSON.parse(readFileSync(ref.path, "utf8"))
      } catch {
        break
      }
      return comparable(ref, graph, context.current)
    }
  }
  throw new BaseError("not-found", id)
}

/** Only the command line supplies a working directory and can opt into loading a graph by path. */
export function resolveBaseArg(rootDir: string, arg: string, cwd?: string): string {
  if (cwd !== undefined && arg.endsWith(".json")) {
    const path = resolve(cwd, arg)
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return baseId({ kind: "file", path: path.replace(/\\/g, "/") })
  }
  const named = arg.startsWith("snapshot:")
  if (!named) {
    const repo = findRepo(rootDir)
    const commit = repo && resolveCommit(repo, arg)
    if (commit) return "git:" + commit.hash
  }
  const name = named ? arg.slice(9) : arg
  const snapshot = listSnapshots(rootDir).find(s => s.name === name)
  if (!snapshot) throw new BaseError("not-found", arg)
  return baseId({ kind: "snapshot", ...snapshot })
}

export function baseErrorText(error: BaseError, m: Messages): string {
  const d = error.mismatch
  return d ? m.changes.notComparable(d.what, d.earlier, d.current) : m.changes.baseNotFound(error.base)
}

export function warningTexts(warnings: readonly BaseWarning[], m: Messages): string[] {
  return warnings.map(warning => {
    const files = warning.files.join(", ")
    switch (warning.kind) {
      case "settings-differ": return m.changes.warnSettings(files)
      case "outside-changes": return m.changes.warnOutside(files)
      case "missing-objects": return m.changes.warnMissing(files)
    }
  })
}
