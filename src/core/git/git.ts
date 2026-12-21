import { spawnSync } from "node:child_process"

export const GIT_TIMEOUT_MS = 20_000
export class GitError extends Error {}
export interface GitRepo { top: string; prefix: string }   // top: the repository root as git prints it; prefix: the project folder inside it, "" or "apps/web/"
export interface Commit { hash: string; subject: string }
export interface RawChange { path: string; status: string; oldMode: string; newMode: string; oldHash: string }   // path from the repository root; status: A, M, D, T or U

const flags = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false"]
const fullHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** No shell or optional locks. In a partial clone a missing object must stay missing. */
function run(cwd: string, args: string[], input?: string, success = 0): Buffer | null {
  try {
    const result = spawnSync("git", [...flags, ...args], {
      cwd, input, windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    })
    return result.error || result.status !== success ? null : result.stdout
  } catch {
    return null
  }
}

const line = (cwd: string, args: string[]) => run(cwd, args)?.toString().replace(/\r?\n$/, "") ?? null

export function findRepo(rootDir: string): GitRepo | null {
  const result = line(rootDir, ["rev-parse", "--show-toplevel", "--show-prefix"])
  if (!result) return null
  const [top, prefix] = result.split("\n")
  if (prefix && !run(rootDir, ["check-ignore", "-q", "."], undefined, 1)) return null
  return top && prefix !== undefined ? { top, prefix } : null
}

export function resolveCommit(repo: GitRepo, revision: string): Commit | null {
  const hash = line(repo.top, ["rev-parse", "--verify", "--quiet", "--end-of-options", revision + "^{commit}"])
  if (!hash || !fullHash.test(hash)) return null
  const subject = line(repo.top, ["log", "-1", "--format=%s", hash, "--"])
  return subject === null ? null : { hash, subject }
}

export const headCommit = (repo: GitRepo): Commit | null => resolveCommit(repo, "HEAD")
export const parentOf = (repo: GitRepo, commit: string): Commit | null => resolveCommit(repo, commit + "^1")

export function recentCommits(repo: GitRepo, count: number): Commit[] {
  const output = run(repo.top, ["log", "-n", String(count), "-z", "--format=%H%n%s"])
  if (!output) return []
  return output.toString().split("\0").filter(Boolean).map(record => {
    const end = record.indexOf("\n")
    return { hash: record.slice(0, end), subject: record.slice(end + 1) }
  })
}

export function currentBranch(repo: GitRepo): string | null {
  return line(repo.top, ["symbolic-ref", "--quiet", "--short", "HEAD"])
}

export function mainBranch(repo: GitRepo): { ref: string; name: string } | null {
  const ref = line(repo.top, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
  if (ref) return { ref, name: ref.slice(ref.indexOf("/") + 1) }
  for (const name of ["main", "master"]) {
    if (line(repo.top, ["rev-parse", "--verify", "--quiet", "refs/heads/" + name])) return { ref: name, name }
  }
  return null
}

export function mergeBase(repo: GitRepo, a: string, b: string): string | null {
  return line(repo.top, ["merge-base", "--", a, b])
}

/** With rename detection off each raw header is followed by exactly one NUL-terminated path. */
export function parseRaw(output: Buffer | string): RawChange[] {
  const fields = output.toString().split("\0")
  const changes: RawChange[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, newMode, oldHash, , status] = fields[i].slice(1).split(" ")
    changes.push({ path: fields[i + 1], status, oldMode, newMode, oldHash })
  }
  return changes
}

function required(repo: GitRepo, args: string[], input?: string): Buffer {
  const bytes = run(repo.top, args, input)
  if (!bytes) throw new GitError()
  return bytes
}

const linked = (mode: string) => mode === "120000" || mode === "160000"

export function changesSince(repo: GitRepo, commit: string): RawChange[] {
  if (!fullHash.test(commit)) throw new GitError()
  // Even with optional locks off, diff can refresh the index for files whose timestamps alone changed.
  // Hash those paths in one batch instead, with the repository's line ending conversion.
  const raw = required(repo, ["-c", "diff.autoRefreshIndex=false", "diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-ext-diff",
    "--no-textconv", "--no-relative", commit, "--"])
  const changes = parseRaw(raw).filter(c => !linked(c.oldMode) && !linked(c.newMode))
  const check = changes.filter(c => (c.status === "M" || c.status === "T") && !/^"|[\r\n]/.test(c.path))
  if (!check.length) return changes
  const hashes = run(repo.top, ["hash-object", "--stdin-paths"], check.map(c => c.path + "\n").join(""))
  if (!hashes) return changes
  const lines = hashes.toString().trimEnd().split("\n")
  if (lines.length !== check.length) return changes
  const same = new Set(check.filter((c, i) => lines[i] === c.oldHash))
  return changes.filter(c => !same.has(c))
}

export function untrackedFiles(repo: GitRepo): string[] {
  return required(repo, ["ls-files", "--others", "--exclude-standard", "-z"]).toString().split("\0").filter(Boolean)
}

export function readBlobs(repo: GitRepo, hashes: readonly string[]): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>()
  if (hashes.length === 0) return blobs
  if (!hashes.every(h => fullHash.test(h))) throw new GitError()
  const output = required(repo, ["cat-file", "--batch"], hashes.join("\n") + "\n")
  let pos = 0
  for (const hash of hashes) {
    const end = output.indexOf(10, pos)
    if (end < 0) throw new GitError()
    const [id, type, size] = output.toString("ascii", pos, end).split(" ")
    if (id !== hash) throw new GitError()
    pos = end + 1
    if (type === "missing") continue
    // Only the header is text. A blob may have any number of line breaks and zero bytes.
    const next = pos + Number(size)
    if (output[next] !== 10) throw new GitError()
    if (type === "blob") blobs.set(hash, output.subarray(pos, next))
    pos = next + 1
  }
  return blobs
}
