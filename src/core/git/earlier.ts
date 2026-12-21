import { relative, resolve } from "node:path"
import { byCode } from "../graph/index.js"
import type { EntryPointDetector } from "../indexer/entrypoints/types.js"
import { indexProject } from "../indexer/indexProject.js"
import type { Graph, NodeSource } from "../model.js"
import { readNodeSource } from "../source.js"
import { diskView, viewKey } from "../view/disk.js"
import { overlayView, type Overlay } from "../view/overlay.js"
import type { ProjectView } from "../view/types.js"
import type { GitBases } from "./bases.js"
import { changesSince, readBlobs, untrackedFiles, type GitRepo } from "./git.js"

export type BaseWarning =
  | { kind: "settings-differ"; files: string[] }    // of package.json, tsconfig.json, jsconfig.json, .gitignore, codegraph.config.json in the project folder: the ones that differ
  | { kind: "outside-changes"; files: string[] }    // files outside the project folder that differ and were read, as paths from the project folder: "../tsconfig.base.json"
  | { kind: "missing-objects"; files: string[] }    // project paths whose earlier content is not in the repository
export interface EarlierState { graph: Graph; view: ProjectView; warnings: BaseWarning[] }   // view: the one the graph was built with, good for that moment only (rule 8)

interface Patch {
  path: string   // absolute, using the spelling of rootDir
  file: string   // relative to the project, including ../ for settings outside it
  hash?: string  // absent at this commit if omitted
}

function patches(rootDir: string, repo: GitRepo, commit: string, known?: GitBases | null): Patch[] {
  // The path supplied to the indexer can use a different name for the same directory as Git's top.
  const top = resolve(rootDir, ...repo.prefix.split("/").filter(Boolean).map(() => ".."))
  const patch = (name: string, hash?: string): Patch => {
    const path = resolve(top, name)
    return { path, file: relative(rootDir, path).replace(/\\/g, "/"), hash }
  }
  const tracked = known?.head.hash === commit ? known.headChanges : changesSince(repo, commit)
  const untracked = known?.untracked ?? untrackedFiles(repo)
  return [
    ...tracked.map(c => patch(c.path, c.status === "A" ? undefined : c.oldHash)),
    ...untracked.map(name => patch(name)),
  ]
}

const settings = [".gitignore", "codegraph.config.json", "jsconfig.json", "package.json", "tsconfig.json"]

function changedSettings(changes: Patch[]): BaseWarning | null {
  const keys = new Set(changes.map(c => viewKey(c.file)))
  const files = settings.filter(file => keys.has(viewKey(file)))
  return files.length ? { kind: "settings-differ", files } : null
}

const outside = (file: string) => file === ".." || file.startsWith("../")

/** Reuse one read-only Git diff for the cache decision, the settings warning and the earlier tree. */
export function gitDifferences(rootDir: string, repo: GitRepo, commit: string, known?: GitBases | null) {
  const changes = patches(rootDir, repo, commit, known)
  const outsidePaths = changes.filter(c => outside(c.file)).map(c => c.file).sort(byCode)
  return { changes, settings: changedSettings(changes), outsideKey: JSON.stringify(outsidePaths) }
}

const scanned = (file: string) => !outside(file) && /(?:\.(?:[cm]?[jt]s|[jt]sx|json)|(?:^|\/)\.gitignore)$/.test(viewKey(file))

function patchedView(rootDir: string, repo: GitRepo, changes: Patch[], indexing: boolean) {
  const overlay: Overlay = { earlier: new Map(), absent: new Set() }
  const missing = new Set<string>()
  const fromGit = new Set<string>()
  const hashes = new Set<string>()
  if (indexing) for (const { file, hash } of changes) {
    if (hash && scanned(file)) hashes.add(hash)
  }
  const batch = readBlobs(repo, [...hashes])
  for (const { path, file, hash } of changes) {
    if (!hash) {
      overlay.absent.add(path)
      continue
    }
    const read = () => {
      const bytes = hashes.has(hash) ? batch.get(hash) : readBlobs(repo, [hash]).get(hash)
      if (bytes === undefined) missing.add(file)
      else fromGit.add(viewKey(file))
      return bytes
    }
    if (indexing && scanned(file)) {
      // A missing blob must be absent even from the directory listing seen by the scanner.
      const bytes = read()
      if (bytes === undefined) overlay.absent.add(path)
      else overlay.earlier.set(path, bytes)
    } else overlay.earlier.set(path, read)
  }
  return { view: overlayView(diskView(rootDir), overlay), missing, fromGit }
}

export function earlierFromGit(rootDir: string, repo: GitRepo, commit: string,
  options: { current: Graph; ignore?: string[]; detectors?: EntryPointDetector[] },
  { changes, settings } = gitDifferences(rootDir, repo, commit)): EarlierState {
  if (!changes.length) return { graph: options.current, view: diskView(rootDir), warnings: [] }
  const { view, missing } = patchedView(rootDir, repo, changes, true)
  let graph: Graph
  try {
    graph = indexProject(rootDir, { view, ignore: options.ignore, detectors: options.detectors })
  } catch (error) {
    throw new Error(`The state of ${commit.slice(0, 7)} cannot be read: ${error instanceof Error ? error.message : error}`)
  }
  const warnings: BaseWarning[] = []
  if (settings) warnings.push(settings)
  const files = view.touched().map(path => relative(rootDir, path).replace(/\\/g, "/")).filter(outside).sort(byCode)
  if (files.length) warnings.push({ kind: "outside-changes", files })
  if (missing.size) warnings.push({ kind: "missing-objects", files: [...missing].sort(byCode) })
  return { graph, view, warnings }
}

/** The code of a node of an earlier graph, read at this moment: its file from git when it differs now from `commit`, else from disk. */
export function earlierSource(rootDir: string, repo: GitRepo, commit: string, graph: Graph, nodeId: string,
  { changes } = gitDifferences(rootDir, repo, commit)): NodeSource {
  const { view, fromGit } = patchedView(rootDir, repo, changes, false)
  const source = readNodeSource(graph, rootDir, nodeId, view)
  // A commit is immutable, even when Git normalized line endings since the graph was indexed.
  if (fromGit.has(viewKey(source.file))) source.stale = false
  return source
}

/** Recompute this warning on refresh even when the commit graph is cached. */
export function settingsWarning(rootDir: string, repo: GitRepo, commit: string): BaseWarning | null {
  return gitDifferences(rootDir, repo, commit).settings
}
