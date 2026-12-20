import type { EntryPoint, GraphNode } from "../../model.js"
import { compilerExports } from "../commonjs.js"
import { projectPath, type DetectorContext, type EntryPointDetector } from "./types.js"

const BUILD_FOLDERS = new Set(["dist", "build", "lib"])
const SOURCE_FOR_JS = [".ts", ".tsx", ".mts", ".cts", ".jsx"]

/** Every string in a value of `exports`: a string, or arrays and objects of them (conditions and subpaths). */
function strings(value: unknown, out: string[]): string[] {
  if (typeof value === "string") out.push(value)
  else if (Array.isArray(value)) for (const v of value) strings(v, out)
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) strings(v, out)
  return out
}

/**
 * The source a path from `main`, `module` or `exports` stands for: the folder as written, then the first folder
 * `dist`, `build` or `lib` replaced by `src`; for each, a `.js`, `.mjs` or `.cjs` file as written, then with
 * `.ts`, `.tsx`, `.mts`, `.cts`, `.jsx`. The first that is among the sources wins.
 */
export function sourceFor(path: string, sources: ReadonlySet<string>): string | undefined {
  const parts = path.split("/")
  const build = parts.slice(0, -1).findIndex((dir) => BUILD_FOLDERS.has(dir))
  const folders = [path]
  if (build !== -1) folders.push([...parts.slice(0, build), "src", ...parts.slice(build + 1)].join("/"))
  for (const candidate of folders) {
    const js = /\.[cm]?js$/.exec(candidate)
    const tries = [candidate, ...(js ? SOURCE_FOR_JS.map((ext) => candidate.slice(0, js.index) + ext) : [])]
    const found = tries.find((p) => sources.has(p))
    if (found) return found
  }
  return undefined
}

/** The `exports` detector: one `export` entry point per function and per class exported from a package entry file. */
export const exportsDetector: EntryPointDetector = {
  name: "exports",
  detect(ctx: DetectorContext): EntryPoint[] {
    const pkg = ctx.packageJson
    if (!pkg) return []
    const sources = new Set(ctx.files.map((f) => f.path))
    const written = [pkg.main, pkg.module].filter((v): v is string => typeof v === "string")
    strings(pkg.exports, written)
    const entryFiles = new Set<string>()
    for (const w of written) {
      if (w.includes("*")) continue
      const source = sourceFor(projectPath(w), sources)
      if (source) entryFiles.add(source)
    }

    const { checker } = ctx.bundle
    const exported = new Map<string, GraphNode>()   // node id → function or class node, first seen first
    for (const file of entryFiles) {
      // `module.exports = …`: the value itself and, for `module.exports = { f, g }`, its properties
      for (const symbol of compilerExports(ctx.bundle.sourceFile(file), checker)) {
        for (const node of ctx.resolver.resolveSymbol(symbol).targets) {
          if ((node.kind === "function" || node.kind === "class") && !exported.has(node.id)) exported.set(node.id, node)
        }
      }
    }

    return [...exported.values()].map((node) => ({
      id: `export:${node.id}`, kind: "export", label: node.name,
      nodes: node.kind === "class"
        ? [node.id, ...ctx.table.nodes.filter((n) => n.kind === "method" && n.parent === node.id).map((n) => n.id)]
        : [node.id],
      detector: "exports", file: node.file, line: node.startLine,
    }))
  },
}
