import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { readOptions } from "../core/indexer/program.js"
import { CONFIG_FILE_NAME, normalMask, readProjectConfig } from "../core/indexer/projectConfig.js"
import { walkSources } from "../core/indexer/scan.js"
import { diskView, viewKey } from "../core/view/disk.js"

const settings = /^(?:package\.json|(?:ts|js)config(?:\.[^.]+)*\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|.+\.d\.[cm]?ts)$/i

/** Read the ignore rules only when their metadata changes. Never open a source file during a freshness check. */
export function projectFingerprint(root: string, ignore: string[] = []): () => string {
  const view = diskView(root)
  const extra = [...new Set(ignore.map(normalMask))].sort()
  let rules: { key: string; masks: string[]; git: string } | undefined
  let configs: { paths: string[]; key: string } | undefined
  const stamp = (path: string) => {
    const info = statSync(`${view.root}/${path}`, { throwIfNoEntry: false })
    return info ? `${path}\0${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}` : `${path}\0-`
  }
  // An extends chain can include arbitrarily named files. Ask the same parser which
  // local paths it used or tried, then check only their metadata until one changes.
  const configStamp = () => {
    const keyOf = (paths: string[]) => paths.map(stamp).join("\0")
    if (!configs || configs.key !== keyOf(configs.paths)) {
      const paths = new Set(["tsconfig.json", "jsconfig.json"])
      const prefix = viewKey(view.root + "/")
      const record = (path: string) => {
        if (viewKey(path).startsWith(prefix)) paths.add(path.slice(prefix.length).replaceAll("\\", "/"))
      }
      readOptions({
        ...view,
        readFile(path) { record(path); return view.readFile(path) },
        fileExists(path) { record(path); return view.fileExists(path) },
      })
      const sorted = [...paths].sort()
      configs = { paths: sorted, key: keyOf(sorted) }
    }
    return configs.key
  }
  return () => {
    const key = stamp(CONFIG_FILE_NAME) + "\0" + stamp(".gitignore")
    if (key !== rules?.key) {
      rules = { key, masks: [...readProjectConfig(view).ignore, ...extra],
        git: view.readFile(`${view.root}/.gitignore`)?.toString("utf8") ?? "" }
    }
    const files: string[] = [stamp("node_modules/.package-lock.json"), stamp("pnpm-workspace.yaml"), configStamp()]
    const add = (path: string) => { files.push(stamp(path)) }
    const { profileFolders } = walkSources(view, rules.masks, rules.git, add, (path, name) => {
      if (settings.test(name)) add(path)
    })
    return createHash("sha256").update(JSON.stringify([key, extra, files.sort(), profileFolders])).digest("hex").slice(0, 20)
  }
}
