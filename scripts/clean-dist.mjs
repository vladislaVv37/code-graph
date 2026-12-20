// Empties the build output before a build: removes the folder dist beside the package.json of this tool, and nothing else.
//   node scripts/clean-dist.mjs        (the first step of `npm run build`)
// tsc never deletes the output of a source that was removed and vite empties only dist/web, while the package ships all
// of dist/: without this an old file would be packed. The folder is worked out from this file's own place (one folder
// up), and it is removed only after checking that it is the folder `dist` directly beside the package.json of codegraph.
import { existsSync, readFileSync, rmSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(fileURLToPath(new URL("..", import.meta.url)))
const dist = join(root, "dist")

const packageName = (() => {
  try {
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name
  } catch {
    return undefined
  }
})()
if (packageName !== "codegraph" || basename(dist) !== "dist" || resolve(dirname(dist)) !== root) {
  console.error(`clean-dist: not removed, ${dist} is not the dist folder beside the package.json of codegraph`)
  process.exit(1)
}
if (existsSync(dist)) rmSync(dist, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
