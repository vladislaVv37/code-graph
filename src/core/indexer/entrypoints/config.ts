import type { EntryPoint } from "../../model.js"
import { CONFIG_FILE_NAME } from "../projectConfig.js"
import { projectPath, type DetectorContext, type EntryPointDetector } from "./types.js"

/** The `config` detector: the `custom` entry points listed in `entryPoints` of codegraph.config.json. */
export const configDetector: EntryPointDetector = {
  name: "config",
  detect(ctx: DetectorContext): EntryPoint[] {
    const sources = new Set(ctx.files.map((f) => f.path))
    return ctx.config.entryPoints.map((entry) => {
      const file = projectPath(entry.file)
      const key = entry.function === undefined ? file : `${file}#${entry.function}`
      const node = !sources.has(file) ? undefined
        : entry.function === undefined ? ctx.table.moduleOf(file)
        : ctx.table.nodes.find((n) => n.file === file && n.name === entry.function)
      if (!node) throw new Error(`${CONFIG_FILE_NAME}: entry point not found: ${key}`)
      return {
        id: `custom:${key}`, kind: "custom", label: entry.label ?? file, nodes: [node.id],
        detector: "config", file, line: node.startLine,
      }
    })
  },
}
