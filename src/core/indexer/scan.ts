import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { resolve } from "node:path"
import ignoreFactory from "ignore"
import picomatch from "picomatch"
import { byCode } from "../graph/index.js"
import { DEFAULT_TEST_FILES, type ProjectConfig } from "./projectConfig.js"

export interface ScannedFile {
  path: string // from the root, separator "/"
  abs: string // absolute, separator "/"
  lang: "js" | "jsx" | "ts" | "tsx"
  text: string
  hash: string // sha1 of the file bytes, hex
  lines: number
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
  let n = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  return text !== "" && !text.endsWith("\n") ? n + 1 : n
}

export function scanProject(
  rootDir: string,
  config: ProjectConfig,
  extraIgnore: string[] = [],
): { files: ScannedFile[]; skipped: number } {
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    throw new Error(`Directory not found: ${rootDir}`)
  }
  const absRoot = resolve(rootDir).replace(/\\/g, "/").replace(/\/$/, "")
  const gitignore = ignoreFactory()
  try {
    gitignore.add(readFileSync(`${absRoot}/.gitignore`, "utf8"))
  } catch {
    // no .gitignore in the root
  }
  const isIgnoredByMask = picomatch([...config.ignore, ...extraIgnore], { dot: true })
  const isTest = picomatch(config.testFiles ?? DEFAULT_TEST_FILES, { dot: true })
  const hasMasks = config.ignore.length + extraIgnore.length > 0

  const files: ScannedFile[] = []
  let skipped = 0

  const walk = (rel: string) => {
    let entries
    try {
      entries = readdirSync(rel === "" ? absRoot : `${absRoot}/${rel}`, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const path = rel === "" ? e.name : `${rel}/${e.name}`
      if (e.isDirectory()) {
        if (SKIPPED_DIRS.has(e.name) || e.name.startsWith(".")) continue
        if (gitignore.ignores(`${path}/`)) continue
        if (hasMasks && isIgnoredByMask(path)) continue
        walk(path)
        continue
      }
      if (!e.isFile()) continue
      const lang = langOf(e.name)
      const isUnsupported = e.name.endsWith(".vue") || e.name.endsWith(".svelte")
      if (!lang && !isUnsupported) continue
      if (lang && isDeclaration(e.name)) continue
      if (gitignore.ignores(path)) continue
      if (hasMasks && isIgnoredByMask(path)) continue
      if (!lang || isUnsupported || e.name.endsWith(".min.js")) {
        skipped++
        continue
      }
      const abs = `${absRoot}/${path}`
      try {
        if (statSync(abs).size > MAX_BYTES) {
          skipped++
          continue
        }
        const bytes = readFileSync(abs)
        const text = bytes.toString("utf8")
        files.push({
          path,
          abs,
          lang,
          text,
          hash: createHash("sha1").update(bytes).digest("hex"),
          lines: countLines(text),
          isTest: isTest(path),
        })
      } catch {
        skipped++
      }
    }
  }
  walk("")
  files.sort((a, b) => byCode(a.path, b.path))
  return { files, skipped }
}
