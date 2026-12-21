import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { expect, test, vi } from "vitest"
import { runCli } from "../../src/cli/main.js"
import * as git from "../../src/core/git/git.js"
import type { ChangeReport } from "../../src/core/model.js"
import { listSnapshots, snapshotDir } from "../../src/core/snapshots/store.js"
import { messages as m } from "../../src/i18n/index.js"
import { APP, EDIT } from "../core/helpers/projects.js"
import { isolateGit, repo } from "../core/helpers/repo.js"
import { tree } from "../core/helpers/tree.js"

isolateGit()
function HOME() {
  const folder = tree({})
  vi.stubEnv("CODEGRAPH_HOME", folder)
  return folder
}
const run = async (...argv: string[]) => {
  let out = "", err = ""
  const code = await runCli(argv, { stdout: (t) => (out += t + "\n"), stderr: (t) => (err += t + "\n"), cwd: process.cwd() })
  return { code, out, err }
}

test("uncommitted changes: the header, the counts, 'affected', the finding and the three sections", async () => {
  HOME()
  const r = repo(APP)
  r.write(EDIT)
  const { code, out } = await run("diff", r.root)
  const json = JSON.parse((await run("diff", r.root, "--json")).out) as ChangeReport
  const lines = out.split("\n")
  expect(code).toBe(0)
  expect(lines[0]).toMatch(/^Since HEAD \([0-9a-f]{7} "First"\), uncommitted changes$/)
  expect(lines[1]).toBe("Added 1 · Changed 1 · Removed 1      Files: 1 changed")
  expect(lines[2]).toBe(m.changes.affected(json.affected!.entryPoints, json.affected!.functions, json.affected!.tests))
  expect(lines[3]).toBe("")
  expect(lines[4]).toBe("Findings (1 new)")
  expect(out).toMatch(/^  ∅ No callers found\s+formatTotal\s+total\.js:3$/m)
  expect(out).toMatch(/^Added\n  \+ formatTotal\s+total\.js:3$/m)
  expect(out).toMatch(/^Changed\n  ~ total\s+total\.js:2$/m)
  expect(out).toMatch(/^Removed\n  − legacy\s+total\.js \(was line 3\)$/m)
  expect(out).not.toContain("Already there before")
  expect(out.trimEnd().split("\n").at(-1)).toBe('Layer rules: none. Add "layers" to codegraph.config.json to check them (README, Configuration).')
  expect(json).toMatchObject({ schemaVersion: 4, base: { kind: "git", label: "HEAD", why: "uncommitted" } })
  expect(json.nodes.map((c) => `${c.status} ${c.id}`)).toEqual(["changed total.js#total", "added total.js#formatTotal", "removed total.js#legacy"])
})

test("diff uses the same read of HEAD to choose the base and to build the earlier graph", async () => {
  HOME()
  const r = repo(APP)
  r.write(EDIT)
  const reads = vi.spyOn(git, "changesSince")
  try {
    expect((await run("diff", r.root)).code).toBe(0)
    expect(reads).toHaveBeenCalledTimes(1)
  } finally {
    reads.mockRestore()
  }
})

const LAYERS = '{ "layers": [{ "name": "ui", "files": ["ui/**"], "mayUse": ["services"] }, { "name": "services", "files": ["services/**"], "mayUse": ["db"] }, { "name": "db", "files": ["db/**"] }] }'
const LAYERED = {
  "package.json": '{ "type": "module" }', "codegraph.config.json": LAYERS,
  "db/users.js": "export function findAll() { return [] }\n",
  "services/user.js": 'import { findAll } from "../db/users.js"\nexport function listUsers() { return findAll() }\n',
  "ui/list.js": 'import { listUsers } from "../services/user.js"\nexport function show() { return listUsers() }\nshow()\n',
  "ui/old.js": 'import { findAll } from "../db/users.js"\nexport function old() { return findAll() }\nold()\n',
}
const LAYERED_EDIT = {
  "db/users.js": 'import { listUsers } from "../services/user.js"\nexport function findAll() { return [] }\nexport function findPaged() { return listUsers() }\n',
  "ui/list.js": 'import { listUsers } from "../services/user.js"\nimport { findAll } from "../db/users.js"\nexport function show() { return listUsers().concat(findAll()) }\nshow()\n',
}

test("a new cycle, new and old layer breaches, a possibly unused function; --all lists what is folded", async () => {
  HOME()
  const r = repo(LAYERED)
  r.write(LAYERED_EDIT)
  const { out } = await run("diff", r.root)
  expect(out).toContain("Findings (4 new)")
  expect(out).toMatch(/^  ! Import cycle\s+db\/users\.js → services\/user\.js → db\/users\.js\n\s+new import: db\/users\.js:1$/m)
  expect(out).toMatch(/^  ! Layer rule broken\s+db → services\s+db\/users\.js:1 imports services\/user\.js$/m)
  expect(out).toMatch(/^  ! Layer rule broken\s+ui → db\s+ui\/list\.js:2 imports db\/users\.js$/m)
  expect(out).toMatch(/^  ∅ Possibly unused \(1\)\s+--all lists them$/m)
  expect(out).not.toContain("ui/old.js")
  expect(out).toContain("Already there before: 1 broken layer rule (--all lists them)")
  expect(out).toContain("Layer rules: 3 layers from codegraph.config.json")
  const all = (await run("diff", r.root, "--all")).out
  expect(all).toMatch(/^  ∅ Exported, no callers in this project\s+findPaged\s+db\/users\.js:3$/m)
  expect(all).toMatch(/^Already there before\n  ! Layer rule broken\s+ui → db\s+ui\/old\.js:1 imports db\/users\.js$/m)
})

test("the header says why this commit: the last commit of a clean tree, the point where a branch left main", async () => {
  HOME()
  const r = repo(APP)
  r.write(EDIT); r.commit("Second")
  expect((await run("diff", r.root)).out.split("\n")[0]).toMatch(/^Since [0-9a-f]{7} "First": clean working tree, showing the last commit$/)
  r.git("checkout", "-q", "-b", "feature")
  r.write({ "tax.js": "export function tax(n) { return n * 0.3 }\n" }); r.commit("Work")
  expect((await run("diff", r.root)).out.split("\n")[0]).toMatch(/^Since the branch point of main \([0-9a-f]{7} "Second"\)$/)
})

test("nothing to compare with exits with 0 and says why: one clean commit; no git and no snapshot; no git program", async () => {
  HOME()
  const one = await run("diff", repo(APP).root)
  expect([one.code, one.out.split("\n")[0]]).toEqual([0, "Nothing to compare with: the only commit has no parent and the working tree is clean."])
  const root = tree(APP)
  const none = await run("diff", root)
  expect([none.code, none.out.split("\n")[0]]).toEqual([0, "Nothing to compare with: this folder is not in a git repository and has no snapshot."])
  expect(none.out.trimEnd().split("\n").at(-1)).toBe("Save a snapshot now (codegraph snapshot) and run codegraph diff after the next change.")
  const json = JSON.parse((await run("diff", root, "--json")).out) as ChangeReport
  expect([json.base, json.nodes, json.affected, [...new Set(json.findings.map((f) => f.state))]]).toEqual([null, [], null, ["now"]])
  const r = repo(APP)
  r.write(EDIT)
  vi.stubEnv("PATH", tree({}))
  const noGit = await run("diff", r.root)
  expect([noGit.code, noGit.out.split("\n")[0]]).toEqual([0, "Nothing to compare with: this folder is not in a git repository and has no snapshot."])
})

test("a repository before the first commit is still a repository", async () => {
  HOME()
  const { root } = repo(APP, { commit: false })
  const result = await run("diff", root)
  expect(result.code).toBe(0)
  expect(result.out.split("\n").slice(0, 2)).toEqual([
    "No earlier state is available for comparison.",
    "Warning: No commit is available in this git repository.",
  ])
})

test("without git: a snapshot, an edit, and the comparison with the snapshot", async () => {
  HOME()
  const root = tree(APP)
  const saved = await run("snapshot", root, "--name", "before")
  expect(saved.out).toBe(`Saved snapshot before\n${snapshotDir(root)}\n`)
  writeFileSync(join(root, "total.js"), EDIT["total.js"])
  const { out } = await run("diff", root)
  expect(out.split("\n")[0]).toMatch(/^Since the snapshot before \(saved \d{4}-\d{2}-\d{2} \d{2}:\d{2}\)$/)
  expect(out.split("\n")[1]).toBe("Added 1 · Changed 1 · Removed 1      Files: 1 changed")
})

test("--base names a graph file, a revision or a snapshot; a name that is nothing exits with 2", async () => {
  HOME()
  const r = repo(APP)
  const file = join(tree({}), "old.json")
  await run("index", r.root, "--out", file)
  await run("snapshot", r.root, "--name", "kept")
  r.write(EDIT); r.commit("Second")
  const base = async (name: string) => (JSON.parse((await run("diff", r.root, "--base", name, "--json")).out) as ChangeReport).base
  expect(await base(file)).toMatchObject({ kind: "file" })
  expect(await base("HEAD~1")).toMatchObject({ kind: "git", subject: "First" })
  expect(await base("kept")).toMatchObject({ kind: "snapshot", name: "kept" })
  expect(await base("snapshot:kept")).toMatchObject({ kind: "snapshot", name: "kept" })
  const unknown = await run("diff", r.root, "--base", "nope")
  expect([unknown.code, unknown.out, unknown.err]).toEqual([2, "", "No such earlier state: nope. Name a git revision, a snapshot or a graph file.\n"])
})

test("a snapshot of another version: named in --base it exits with 2 and the reason; as the default it is left out with a warning", async () => {
  HOME()
  const root = tree(APP)
  await run("snapshot", root, "--name", "old")
  const path = join(snapshotDir(root), listSnapshots(root)[0].id + ".json.gz")
  const saved = JSON.parse(gunzipSync(readFileSync(path)).toString())
  saved.graph.tool.version = "0.0.1"
  writeFileSync(path, gzipSync(JSON.stringify(saved)))
  const named = await run("diff", root, "--base", "old")
  expect([named.code, named.err]).toEqual([2, expect.stringContaining("That graph was made by codegraph 0.0.1")])
  const byDefault = await run("diff", root)
  expect(byDefault.code).toBe(0)
  expect(byDefault.out.split("\n")[0]).toBe("No earlier state is available for comparison.")
  expect(byDefault.out).toMatch(/^Warning: The newest snapshot was not used: That graph was made by codegraph 0\.0\.1/m)
})

test("a mistake in the layer rules stops diff and names the layer and the field; a mistake in the earlier rules does not", async () => {
  HOME()
  const r = repo({ ...APP, "codegraph.config.json": '{ "layers": [{ "name": "ui", "files": ["ui/**"], "mayUse": ["service"] }] }' })
  r.write(EDIT)
  const now = await run("diff", r.root)
  expect([now.code, now.err]).toEqual([1, 'codegraph.config.json: layer "ui" names an unknown layer "service" in "mayUse".\n'])
  r.write({ "codegraph.config.json": "{}" })
  const fixed = await run("diff", r.root)
  expect(fixed.code).toBe(0)
  expect(fixed.out).toMatch(/^Warning: The settings differ between the two states \(codegraph\.config\.json\)/m)
})

test("diff leaves the repository as it was: the index and the list of files", async () => {
  HOME()
  const r = repo(APP)
  r.write(EDIT)
  r.touch("tax.js")
  const state = () => [readFileSync(join(r.root, ".git/index")).toString("hex"),
    readdirSync(r.root, { recursive: true }).map(String).filter((p) => !p.startsWith(".git")).sort().join()]
  const before = state()
  expect((await run("diff", r.root)).code).toBe(0)
  expect((await run("diff", r.root, "--base", "HEAD", "--all")).code).toBe(0)
  expect(state()).toEqual(before)
})

test("a section shows twenty rows and says how many more there are; --all shows every row", async () => {
  HOME()
  const fns = (n: number) => Array.from({ length: n }, (_, i) => `export function f${i}() {}\n`).join("")
  const r = repo({ "package.json": '{ "type": "module" }', "a.js": fns(1) })
  r.write({ "a.js": fns(26) })
  const rows = (out: string) => out.split("\n").filter((l) => l.startsWith("  + ")).length
  const short = (await run("diff", r.root)).out
  expect(rows(short)).toBe(20)
  expect(short).toContain("… and 5 more (--all lists them)")
  expect(rows((await run("diff", r.root, "--all")).out)).toBe(25)
})

test("diff still reports removals when the last source file is gone", async () => {
  HOME()
  const r = repo({ "a.js": "export function gone() {}\n" })
  r.write({ "a.js": null })
  const result = await run("diff", r.root, "--json")
  expect(result.code).toBe(0)
  expect(JSON.parse(result.out).nodes).toMatchObject([{ status: "removed", id: "a.js#gone" }])
})

test("snapshot: save, list with the folder, delete one, delete all, refuse a bad name", async () => {
  HOME()
  const root = tree(APP)
  await run("snapshot", root, "--name", "one")
  await run("snapshot", root)
  const list = (await run("snapshot", "--list", root)).out
  expect(list.split("\n")[0]).toBe(`Snapshots of this project, kept in ${snapshotDir(root)}`)
  expect(list).toMatch(/^one\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/m)
  expect((await run("snapshot", "--delete", "one", root)).out).toBe("Deleted snapshot one\n")
  const again = await run("snapshot", "--delete", "one", root)
  expect([again.code, again.err]).toEqual([2, "No snapshot named one.\n"])
  expect((await run("snapshot", "--delete-all", root)).out).toBe("Deleted 1 snapshot\n")
  expect((await run("snapshot", "--list", root)).out).toBe(`No snapshots of this project yet. They are kept in ${snapshotDir(root)}\n`)
  const bad = await run("snapshot", root, "--name", "a b")
  expect([bad.code, bad.err]).toEqual([1, "A snapshot name may hold letters, digits, dots, dashes and underscores, 40 at most.\n"])
})

test("--help names the two commands", async () => {
  const { code, out } = await run("--help")
  expect(code).toBe(0)
  expect(out).toContain("  codegraph diff [dir] [--base <revision | snapshot | file.json>] [--all] [--json]\n")
  expect(out).toContain("  codegraph snapshot [dir] [--name <name>] | --list | --delete <name> | --delete-all\n")
})

test("snapshot refuses conflicting operations before changing the store, even if sources cannot be indexed", async () => {
  HOME()
  const root = tree(APP)
  expect((await run("snapshot", root, "--name", "one")).code).toBe(0)
  expect((await run("snapshot", root, "--name", "one")).err).toBe("A snapshot named one already exists. Delete it first (codegraph snapshot --delete one) or pick another name.\n")
  expect((await run("snapshot", root, "--delete-all", "--list")).code).toBe(1)
  writeFileSync(join(root, "codegraph.config.json"), "{")
  expect((await run("snapshot", root, "--list")).out).toMatch(/^one\s+/m)
  expect((await run("snapshot", root, "--delete", "one")).code).toBe(0)
})

test("masks are used for both indexes, and a damaged default snapshot can be skipped", async () => {
  HOME()
  const root = tree(APP)
  const args = ["--ignore", "tax.js"]
  await run("snapshot", root, "--name", "one", ...args)
  const json = JSON.parse((await run("diff", root, "--json", ...args)).out) as ChangeReport
  expect(json.base?.kind).toBe("snapshot")
  expect(json.files).toEqual([])
  expect((await run("diff", root, "--base", "one")).code).toBe(2)
  writeFileSync(join(snapshotDir(root), listSnapshots(root)[0].id + ".json.gz"), "broken")
  expect((await run("diff", root, "--base", "one")).code).toBe(2)
  const fallback = await run("diff", root, "--json")
  expect(fallback.code).toBe(0)
  expect(JSON.parse(fallback.out)).toMatchObject({ base: null, warnings: [expect.stringContaining("The newest snapshot was not used")] })
})
