import {
  changesSince, currentBranch, findRepo, GitError, mainBranch, mergeBase, parentOf, recentCommits, resolveCommit,
  untrackedFiles, type Commit, type GitRepo, type RawChange,
} from "./git.js"

export interface GitBases {
  repo: GitRepo
  head: Commit
  dirty: boolean                 // changed or untracked files inside the project folder
  headChanges: RawChange[]       // for this comparison only, never kept with a cached graph
  untracked?: string[]           // omitted when tracked changes already settled the choice
  mainBranch: string | null      // the name without the remote: "main", "trunk"
  branchPoint: Commit | null     // where the current branch left the main one; null on the main branch and on a branch with no commit of its own
  recent: Commit[]               // HEAD and the 15 commits before it
  default: { commit: Commit; why: "uncommitted" | "branch-point" | "last-commit" } | null
}

export function gitBases(rootDir: string): GitBases | null {
  const repo = findRepo(rootDir)
  if (!repo) return null
  const recent = recentCommits(repo, 16)
  const head = recent[0]
  if (!head) return null
  try {
    const headChanges = changesSince(repo, head.hash)
    const edited = headChanges.some(change => change.path.startsWith(repo.prefix))
    const untracked = edited ? undefined : untrackedFiles(repo)
    const dirty = edited || !!untracked?.some(path => path.startsWith(repo.prefix))
    const main = mainBranch(repo)
    const hash = main && currentBranch(repo) !== main.name ? mergeBase(repo, head.hash, main.ref) : null
    const branchPoint = hash && hash !== head.hash ? resolveCommit(repo, hash) : null
    const base = { repo, head, dirty, headChanges, untracked, mainBranch: main?.name ?? null, branchPoint, recent }
    if (dirty) return { ...base, default: { commit: head, why: "uncommitted" } }
    if (branchPoint) return { ...base, default: { commit: branchPoint, why: "branch-point" } }
    const parent = parentOf(repo, head.hash)
    return { ...base, default: parent ? { commit: parent, why: "last-commit" } : null }
  } catch (error) {
    if (error instanceof GitError) return null
    throw error
  }
}
