import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, vi } from "vitest"
import { tree } from "./tree.js"

export interface Repo {
  root: string                                             // a folder in the OS temp folder, removed after the test
  git(...args: string[]): string                           // git in the repository, with the isolated config; stdout without the last line break
  write(files: Record<string, string | Buffer | null>): void   // null deletes the file
  commit(message: string): string                          // `add -A`, commit; the hash
  touch(path: string): void                                // rewrites the file with the same content and moves its time one minute forward
}

const emptyConfig = () => join(tree({ config: "" }), "config")

/** Call once at the top of a test file that runs the tool on a repository: no global and no system git config is read. */
export function isolateGit(): void {
  beforeEach(() => {
    vi.stubEnv("GIT_CONFIG_GLOBAL", emptyConfig())
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1")
  })
  afterEach(() => vi.unstubAllEnvs())
}

/** A repository on the branch `main` with `files` written and, unless `commit: false`, committed as "First". */
export function repo(files: Record<string, string | Buffer>, options: { commit?: boolean } = {}): Repo {
  const root = tree({})
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: emptyConfig(), GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  }
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: root, env, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).replace(/\r?\n$/, "")
  const write: Repo["write"] = (contents) => {
    for (const [name, data] of Object.entries(contents)) {
      const file = join(root, name)
      if (data === null) rmSync(file, { force: true })
      else {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, data)
      }
    }
  }
  const commit = (message: string) => {
    git("add", "-A")
    git("commit", "-q", "-m", message)
    return git("rev-parse", "HEAD")
  }
  const touch = (path: string) => {
    const file = join(root, path)
    writeFileSync(file, readFileSync(file))
    const later = new Date(Date.now() + 60_000)
    utimesSync(file, later, later)
  }
  git("init", "-q", "-b", "main")
  git("config", "core.autocrlf", "false")
  git("config", "core.symlinks", "false")
  git("config", "commit.gpgsign", "false")
  write(files)
  if (options.commit !== false) commit("First")
  return { root, git, write, commit, touch }
}
