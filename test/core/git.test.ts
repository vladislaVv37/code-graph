import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { changesSince, currentBranch, findRepo, GitError, headCommit, parseRaw, readBlobs, resolveCommit, untrackedFiles } from "../../src/core/git/git.js"
import { gitBases } from "../../src/core/git/bases.js"
import { isolateGit, repo, type Repo } from "./helpers/repo.js"
import { tree } from "./helpers/tree.js"

isolateGit()
const HEAD = (r: Repo) => r.git("rev-parse", "HEAD")
const pick = (root: string) => { const b = gitBases(root); return b?.default ? `${b.default.why} ${b.default.commit.subject}` : null }

test("the raw list of a diff is read record by record", () => {
  const z = "\0", h = (c: string) => c.repeat(40)
  const raw = `:100644 100644 ${h("a")} ${h("0")} M${z}src/a b.js${z}:000000 100644 ${h("0")} ${h("b")} A${z}new.js${z}:100644 000000 ${h("c")} ${h("0")} D${z}папка/б.js${z}`
  expect(parseRaw(Buffer.from(raw))).toEqual([
    { path: "src/a b.js", status: "M", oldMode: "100644", newMode: "100644", oldHash: h("a") },
    { path: "new.js", status: "A", oldMode: "000000", newMode: "100644", oldHash: h("0") },
    { path: "папка/б.js", status: "D", oldMode: "100644", newMode: "000000", oldHash: h("c") },
  ])
})

test("the project folder is found inside its repository, with spaces and non-ASCII letters in the path", () => {
  const r = repo({ "apps/мой проект/a.js": "function a() {}\n", "other/b.js": "" })
  expect(findRepo(join(r.root, "apps/мой проект"))?.prefix).toBe("apps/мой проект/")
  expect(findRepo(r.root)?.prefix).toBe("")
})

test("a folder outside a repository, a folder its repository ignores and a machine without git have no repository", () => {
  expect(findRepo(tree({ "a.js": "" }))).toBeNull()
  const r = repo({ ".gitignore": "scratch/\n", "scratch/p/a.js": "", "a.js": "" })
  expect(findRepo(join(r.root, "scratch/p"))).toBeNull()
  vi.stubEnv("PATH", tree({}))
  expect(findRepo(r.root)).toBeNull()
  expect(gitBases(r.root)).toBeNull()
})

test("changes since a commit: edits, deletions and additions of the whole repository, without what only looks changed", () => {
  const r = repo({ "a.js": "function a() { return 1 }\n", "dir/b.js": "function b() {}\n", "c.js": "function c() {}\n", "папка/д.js": "function d() {}\n" })
  const first = HEAD(r)
  r.write({ "a.js": "function a() { return 2 }\n", "dir/b.js": null, "new.js": "function n() {}\n", "untracked.js": "function u() {}\n", "папка/д.js": "function d() { return 1 }\n" })
  r.git("add", "new.js")
  r.touch("c.js")
  const at = findRepo(r.root)!
  expect(changesSince(at, first).map((c) => `${c.status} ${c.path}`).sort()).toEqual(["A new.js", "D dir/b.js", "M a.js", "M папка/д.js"])
  expect(untrackedFiles(at)).toEqual(["untracked.js"])
})

test("a working copy with CRLF line ends over LF in the commit is not a change", () => {
  const r = repo({ "a.js": "function a() {}\n" })
  r.git("config", "core.autocrlf", "true")
  r.write({ "a.js": "function a() {}\r\n" })
  expect(changesSince(findRepo(r.root)!, HEAD(r))).toEqual([])
})

test("symbolic links are not part of the list", () => {
  const r = repo({ "a.js": "x\n" })
  r.git("update-index", "--add", "--cacheinfo", `120000,${r.git("hash-object", "-w", "a.js")},link`)
  r.git("commit", "-q", "-m", "link")                      // the working tree has no file `link`: git reports it as deleted
  expect(changesSince(findRepo(r.root)!, HEAD(r))).toEqual([])
})

test("earlier contents are read in one run, as bytes; an object that is not in the repository has no entry", () => {
  const bytes = Buffer.from([0, 255, 10, 13, 10])
  const r = repo({ "a.js": "one\n", "b.bin": bytes })
  const [a, b] = [r.git("rev-parse", "HEAD:a.js"), r.git("rev-parse", "HEAD:b.bin")]
  const blobs = readBlobs(findRepo(r.root)!, [a, b, "0".repeat(39) + "1"])
  expect(blobs.size).toBe(2)
  expect(blobs.get(a)?.toString()).toBe("one\n")
  expect(blobs.get(b)?.equals(bytes)).toBe(true)
})

test("no command of the tool rewrites the index, also when a file only looks changed", () => {
  const r = repo({ "a.js": "function a() {}\n", "b.js": "function b() {}\n" })
  const head = HEAD(r)
  r.touch("a.js")
  const index = () => readFileSync(join(r.root, ".git/index"))
  const before = index()
  const at = findRepo(r.root)!
  gitBases(r.root)
  changesSince(at, head)
  untrackedFiles(at)
  expect(index().equals(before)).toBe(true)
})

test("uncommitted changes and untracked files: the default is HEAD", () => {
  const r = repo({ "a.js": "1\n" })
  r.write({ "a.js": "2\n" })
  expect(pick(r.root)).toBe("uncommitted First")
  expect(gitBases(r.root)).toMatchObject({ dirty: true, head: { subject: "First" } })
  const u = repo({ "a.js": "1\n" })
  u.write({ "new.js": "1\n" })
  expect(pick(u.root)).toBe("uncommitted First")
})

test("a clean tree: the commit before the last one; with one commit, nothing", () => {
  const r = repo({ "a.js": "1\n" })
  expect(gitBases(r.root)).toMatchObject({ default: null, dirty: false })
  r.write({ "a.js": "2\n" })
  r.commit("Second")
  expect(pick(r.root)).toBe("last-commit First")
})

test("a clean branch that left main: the point where it left; a branch with no commit of its own: the last commit", () => {
  const r = repo({ "a.js": "1\n" })
  r.write({ "a.js": "2\n" }); r.commit("Second")
  r.git("checkout", "-q", "-b", "feature")
  expect(pick(r.root)).toBe("last-commit First")
  r.write({ "a.js": "3\n" }); r.commit("Work 1")
  r.write({ "a.js": "4\n" }); r.commit("Work 2")
  expect(pick(r.root)).toBe("branch-point Second")
  expect(gitBases(r.root)).toMatchObject({ mainBranch: "main", branchPoint: { subject: "Second" } })
})

test("the main branch is the one origin/HEAD names", () => {
  const r = repo({ "a.js": "1\n" })
  const first = HEAD(r)
  r.git("update-ref", "refs/remotes/origin/trunk", first)
  r.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
  r.git("checkout", "-q", "-b", "feature")
  r.write({ "a.js": "2\n" }); r.commit("Work")
  expect(gitBases(r.root)).toMatchObject({ mainBranch: "trunk", default: { why: "branch-point", commit: { hash: first } } })
})

test("an uncommitted edit in a neighbouring folder of the repository does not make the project dirty", () => {
  const r = repo({ "app/a.js": "1\n", "other/b.js": "1\n" })
  r.write({ "app/a.js": "2\n" }); r.commit("Second")
  r.write({ "other/b.js": "2\n" })
  expect(pick(join(r.root, "app"))).toBe("last-commit First")
  expect(pick(join(r.root, "other"))).toBe("uncommitted Second")
})

test("a repository without a commit has no git bases", () => {
  expect(gitBases(repo({ "a.js": "" }, { commit: false }).root)).toBeNull()
})

test("the recent commits start with HEAD and stop at sixteen", () => {
  const r = repo({ "a.js": "0\n" })
  for (let i = 1; i <= 17; i++) { r.write({ "a.js": `${i}\n` }); r.commit(`Commit ${i}`) }
  const recent = gitBases(r.root)!.recent
  expect([recent.length, recent[0].subject, recent[15].subject]).toEqual([16, "Commit 17", "Commit 2"])
})

test("a revision a person names becomes a hash or nothing; a name that looks like an option is not run as one", () => {
  const r = repo({ "a.js": "1\n" })
  const first = HEAD(r)
  r.write({ "a.js": "2\n" }); r.commit("Second: \"quotes\" and a\ttab")
  const at = findRepo(r.root)!
  expect(resolveCommit(at, "HEAD~1")).toEqual({ hash: first, subject: "First" })
  expect(headCommit(at)?.subject).toBe("Second: \"quotes\" and a\ttab")
  expect(resolveCommit(at, "no-such-branch")).toBeNull()
  expect(resolveCommit(at, "--output=owned.txt")).toBeNull()
  expect(existsSync(join(r.root, "owned.txt"))).toBe(false)
})

test("a detached HEAD ahead of main keeps the branch point even when edits make HEAD the default", () => {
  const r = repo({ "a.js": "1\n" })
  const first = HEAD(r)
  r.git("checkout", "-q", "--detach")
  r.write({ "a.js": "2\n" })
  r.commit("Work")
  expect(currentBranch(findRepo(r.root)!)).toBeNull()
  expect(pick(r.root)).toBe("branch-point First")
  r.write({ "a.js": "3\n" })
  expect(gitBases(r.root)).toMatchObject({ branchPoint: { hash: first }, default: { why: "uncommitted" } })
})

test("failed reads of files and blobs are distinct from an empty result", () => {
  const r = repo({ "a.js": "1\n" })
  const at = findRepo(r.root)!
  const first = HEAD(r)
  vi.stubEnv("PATH", tree({}))
  expect(() => changesSince(at, first)).toThrow(GitError)
  expect(() => untrackedFiles(at)).toThrow(GitError)
  expect(() => readBlobs(at, [first])).toThrow(GitError)
})
