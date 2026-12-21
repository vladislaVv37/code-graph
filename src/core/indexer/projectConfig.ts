import { parseLayers, type LayerRule } from "../changes/layers.js"
import type { ProjectView } from "../view/types.js"

export interface ProjectConfig {
  ignore: string[]
  testFiles: string[] | null // null: default masks
  entryPoints: { file: string; function?: string; label?: string }[]
}

export const DEFAULT_TEST_FILES: string[] = ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/test/**", "**/tests/**"]

export const CONFIG_FILE_NAME = "codegraph.config.json"

/** The text without a leading byte order mark (U+FEFF), which some Windows tools write and JSON.parse rejects. */
export const withoutBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

export function normalMask(mask: string): string {
  if (!mask.trim()) throw new Error("An ignore or test mask cannot be empty.")
  return mask.replace(/\\/g, "/").replace(/^\.\//, "")
}

function masks(value: unknown, key: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(v => typeof v !== "string" || !v.trim())) {
    throw new Error(CONFIG_FILE_NAME + ": " + key + " must be an array of non-empty strings.")
  }
  return value.map(normalMask)
}

function configObject(view: ProjectView): Record<string, unknown> {
  const file = `${view.root}/${CONFIG_FILE_NAME}`
  if (!view.fileExists(file)) return {}
  let raw: unknown
  try {
    const bytes = view.readFile(file)
    if (bytes === undefined) throw new Error("the file cannot be read")
    raw = JSON.parse(withoutBom(bytes.toString("utf8")))
  } catch (e) {
    throw new Error(`${CONFIG_FILE_NAME}: ${e instanceof Error ? e.message : String(e)} (${file})`)
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${CONFIG_FILE_NAME}: expected a JSON object (${file})`)
  }
  return raw as Record<string, unknown>
}

/** Only the commands that check layers validate them. Older project states can have different rules. */
export function readLayerRules(view: ProjectView): LayerRule[] | null {
  return parseLayers(configObject(view).layers)
}

/** Reads the optional codegraph.config.json in the root of the view (a leading byte order mark is skipped). No file (or no folder): empty values. */
export function readProjectConfig(view: ProjectView): ProjectConfig {
  const o = configObject(view)
  for (const key of Object.keys(o)) {
    if (!["ignore", "testFiles", "entryPoints", "layers", "$schema"].includes(key)) {
      throw new Error(`${CONFIG_FILE_NAME}: unknown option "${key}". Expected ignore, testFiles, entryPoints or layers.`)
    }
  }
  const entries = o.entryPoints === undefined ? [] : o.entryPoints
  if (!Array.isArray(entries)) throw new Error(`${CONFIG_FILE_NAME}: entryPoints must be an array.`)
  const entryPoints = entries.map((entry, i) => {
    const prefix = `${CONFIG_FILE_NAME}: entryPoints[${i}]`
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.file !== "string" || !entry.file.trim()) {
      throw new Error(`${prefix} must be an object with a file name.`)
    }
    for (const [key, value] of Object.entries(entry)) {
      if (!["file", "function", "label"].includes(key)) throw new Error(`${prefix}: unknown option "${key}".`)
      if (typeof value !== "string" || !value.trim()) throw new Error(`${prefix}.${key} must be a non-empty string.`)
    }
    return entry as ProjectConfig["entryPoints"][number]
  })
  return { ignore: masks(o.ignore, "ignore"), testFiles: o.testFiles === undefined ? null : masks(o.testFiles, "testFiles"), entryPoints }
}
