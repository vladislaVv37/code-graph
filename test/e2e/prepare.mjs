// Each run starts with fresh projects and a private data folder shared with the browser test servers.
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { makeBigProject } from "./big-project.mjs"

const target = ".tmp/e2e-shop"
const changes = ".tmp/e2e-changes", nogit = ".tmp/e2e-nogit", home = resolve(".tmp/e2e-home")
for (const path of [target, changes, nogit, home]) rmSync(path, { recursive: true, force: true })
mkdirSync(".tmp", { recursive: true })
cpSync("test/fixtures/shop", target, { recursive: true })
makeBigProject(".tmp/e2e-big")

for (const dir of [changes, nogit]) cpSync("test/fixtures/changes/before", dir, { recursive: true })
const git = (...args) => execFileSync("git", [
  "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
  "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args,
], { cwd: changes, windowsHide: true })
const old = join(changes, "src/old.js")
writeFileSync(old, "export function oldHelper() {\n  return 0\n}\n")
git("init", "-q", "-b", "main")
git("add", "-A")
git("commit", "-m", "Add the users app")
rmSync(old)
git("add", "-A")
git("commit", "-m", "Drop the old helper")

execFileSync(process.execPath, ["dist/cli/main.js", "snapshot", nogit, "--name", "before"], {
  env: { ...process.env, CODEGRAPH_HOME: home }, windowsHide: true,
})
for (const dir of [changes, nogit]) cpSync("test/fixtures/changes/after", dir, { recursive: true })
