import ignoreFactory from "ignore"
import picomatch from "picomatch"
import { byCode } from "../graph/index.js"
import type { SkippedFile } from "../model.js"
import { decodeText, fileHash, sourceLineBreak } from "../view/disk.js"
import type { ProjectView } from "../view/types.js"
import { DEFAULT_TEST_FILES, normalMask, type ProjectConfig } from "./projectConfig.js"

export interface ScannedFile {
  path: string // from the root, separator "/"
  abs: string // absolute, separator "/"
  lang: "js" | "jsx" | "ts" | "tsx"
  text: string
  hash: string // sha1 of the file with CRLF treated as LF
  lines: number
  bytes: number
  isTest: boolean
}

const MAX_BYTES = 512 * 1024
const SKIPPED_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "coverage"])
const LANG = new Map<string, ScannedFile["lang"]>([
  ["js", "js"], ["cjs", "js"], ["mjs", "js"], ["jsx", "jsx"], ["ts", "ts"], ["cts", "ts"], ["mts", "ts"], ["tsx", "tsx"],
])

/** The language of a source file: its name has a dot that is not its first character, and an extension of LANG after the last one. */
const langOf = (name: string): ScannedFile["lang"] | undefined => {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? LANG.get(name.slice(dot + 1)) : undefined
}
const isDeclaration = (name: string) => /\.d\.[cm]?ts$/.test(name)

const countLines = (text: string) => {
  if (!text) return 0
  const breaks = new RegExp(sourceLineBreak, "g")
  let n = 0
  while (breaks.test(text)) n++
  return sourceLineBreak.test(text.at(-1)!) ? n : n + 1
}

/** The indexer and the metadata check must walk the same tree, including ignore masks and browser profiles. */
export function walkSources(
  view: ProjectView,
  ignore: string[],
  gitRules: string,
  visit: (path: string, lang: ScannedFile["lang"] | undefined) => void,
  other?: (path: string, name: string) => void,
): { unmatchedIgnore?: string[]; profileFolders?: string[] } {
  const absRoot = view.root
  if (!view.dirExists(absRoot)) throw new Error(`Directory not found: ${absRoot}`)
  const gitignore = ignoreFactory().add(gitRules)
  const masks = [...new Set(ignore.map(normalMask))].map(mask => ({
    mask, matches: picomatch(mask, { dot: true }), matched: false,
  }))
  const isIgnoredByMask = (path: string) => {
    let ignore = false
    for (const rule of masks) if (rule.matches(path)) {
      rule.matched = true
      ignore = true
    }
    return ignore
  }
  const profileFolders: string[] = []

  const walk = (rel: string) => {
    const entries = view.readDir(rel === "" ? absRoot : `${absRoot}/${rel}`)
    if (entries === undefined) return
    // Chromium data folders often contain thousands of extension scripts. Avoid broad name-only exclusions.
    if (rel && (/(?:^|\/)(?:Edge|Chrome|Chromium|Brave-Browser)\/User Data$/i.test(rel)
        || (entries.some(e => e.name === "Local State" && e.kind === "file")
          && entries.some(e => /^(?:Default|Profile \d+)$/.test(e.name) && e.kind === "dir"))
        || (entries.some(e => e.name === "Preferences" && e.kind === "file")
          && entries.some(e => e.name === "Extensions" && e.kind === "dir")))) {
      profileFolders.push(rel)
      return
    }
    for (const e of entries) {
      const path = rel === "" ? e.name : `${rel}/${e.name}`
      if (e.kind === "dir") {
        if (SKIPPED_DIRS.has(e.name) || e.name.startsWith(".")) continue
        if (gitignore.ignores(`${path}/`)) continue
        if (isIgnoredByMask(path)) continue
        walk(path)
        continue
      }
      if (e.kind !== "file") continue
      const lang = langOf(e.name)
      const isUnsupported = /\.(?:astro|vue|svelte)$/i.test(e.name)
      if ((!lang && !isUnsupported) || isDeclaration(e.name)) {
        other?.(path, e.name)
        continue
      }
      if (gitignore.ignores(path)) continue
      if (isIgnoredByMask(path)) continue
      visit(path, lang)
    }
  }
  walk("")
  const unmatchedIgnore = masks.filter(rule => !rule.matched).map(rule => rule.mask).sort(byCode)
  return { ...(unmatchedIgnore.length && { unmatchedIgnore }),
    ...(profileFolders.length && { profileFolders: profileFolders.sort(byCode) }) }
}

export function scanProject(view: ProjectView, config: ProjectConfig, extraIgnore: string[] = []) {
  const gitRules = view.readFile(`${view.root}/.gitignore`)?.toString("utf8") ?? ""
  const isTest = picomatch(config.testFiles ?? DEFAULT_TEST_FILES, { dot: true })
  const files: ScannedFile[] = []
  const skipped: SkippedFile[] = []
  const notes = walkSources(view, [...config.ignore, ...extraIgnore], gitRules, (path, lang) => {
    if (!lang) return skipped.push({ path, reason: "unsupported" })
    if (path.endsWith(".min.js")) return skipped.push({ path, reason: "minified" })
    const abs = `${view.root}/${path}`
    const size = view.fileSize(abs)
    if (size !== undefined && size > MAX_BYTES) return skipped.push({ path, reason: "too-large" })
    const bytes = size === undefined ? undefined : view.readFile(abs)
    if (bytes === undefined) return skipped.push({ path, reason: "unreadable" })
    const text = decodeText(bytes)
    files.push({ path, abs, lang, text, bytes: bytes.length, hash: fileHash(bytes), lines: countLines(text), isTest: isTest(path) })
  })
  files.sort((a, b) => byCode(a.path, b.path))
  skipped.sort((a, b) => byCode(a.path, b.path))
  return { files, skipped, ...notes }
}
