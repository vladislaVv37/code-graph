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

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])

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
  const entryPoints: ProjectConfig["entryPoints"] = []
  if (Array.isArray(o.entryPoints)) {
    for (const e of o.entryPoints) {
      if (e === null || typeof e !== "object") continue
      const r = e as Record<string, unknown>
      if (typeof r.file !== "string") continue
      entryPoints.push({
        file: r.file,
        ...(typeof r.function === "string" ? { function: r.function } : {}),
        ...(typeof r.label === "string" ? { label: r.label } : {}),
      })
    }
  }
  return {
    ignore: strings(o.ignore),
    testFiles: Array.isArray(o.testFiles) ? strings(o.testFiles) : null,
    entryPoints,
  }
}
