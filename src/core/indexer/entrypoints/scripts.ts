import picomatch from "picomatch"
import type { EntryPoint } from "../../model.js"
import { runsCodeOnLoad } from "../imports.js"
import { projectPath, type DetectorContext, type EntryPointDetector } from "./types.js"

/** Tool config files, matched against the file name in any folder. */
const isToolConfig = picomatch(["*.config.*", ".*", "jest.setup.*", "vitest.setup.*", "setupTests.*"], { basename: true, dot: true })

const RUNNERS = new Set(["node", "tsx", "ts-node"])
const SOURCE_FILE = /\.(js|cjs|mjs|jsx|ts|cts|mts|tsx)$/
const SCRIPT_FOLDERS = new Set(["bin", "scripts"])

/** Files named in `bin`: a string or an object of strings. */
function binFiles(bin: unknown): string[] {
  if (typeof bin === "string") return [bin]
  if (bin === null || typeof bin !== "object" || Array.isArray(bin)) return []
  return Object.values(bin).filter((v): v is string => typeof v === "string")
}

/**
 * Files a package script runs: after each word `node`, `tsx` or `ts-node`, the first following word that ends with
 * a source extension, looked for up to the next `&&`, `||`, `;` or `|`.
 */
export function scriptFiles(command: string): string[] {
  const out: string[] = []
  for (const part of command.split(/&&|\|\||;|\|/)) {
    const words = part.split(/\s+/).map((w) => w.replace(/^["']+|["']+$/g, "")).filter((w) => w !== "")
    words.forEach((word, i) => {
      if (!RUNNERS.has(word)) return
      const file = words.slice(i + 1).find((w) => SOURCE_FILE.test(w))
      if (file) out.push(file)
    })
  }
  return out
}

const hasNodeShebang = (text: string): boolean => {
  const first = text.split("\n", 1)[0]
  return first.startsWith("#!") && first.includes("node")
}

const inScriptFolder = (path: string): boolean => path.split("/").slice(0, -1).some((dir) => SCRIPT_FOLDERS.has(dir))

/** The `scripts` detector: one `script` entry point on the `<module>` node of each file that is run directly. */
export const scriptsDetector: EntryPointDetector = {
  name: "scripts",
  detect(ctx: DetectorContext): EntryPoint[] {
    const pkg = ctx.packageJson
    const named = new Set<string>()
    for (const file of binFiles(pkg?.bin)) named.add(projectPath(file))
    const scripts = pkg?.scripts
    if (scripts !== null && typeof scripts === "object" && !Array.isArray(scripts)) {
      for (const command of Object.values(scripts)) {
        if (typeof command === "string") for (const file of scriptFiles(command)) named.add(projectPath(file))
      }
    }

    const out: EntryPoint[] = []
    for (const file of ctx.files) {
      if (file.isTest || isToolConfig(file.path)) continue
      // a type-only import hides a file of a script folder (it may hold only types) but not a file that runs code
      const runs = named.has(file.path) || hasNodeShebang(file.text)
        || (!ctx.valueImportedFiles.has(file.path) && runsCodeOnLoad(ctx.bundle.sourceFile(file.path), ctx.table))
        || (inScriptFolder(file.path) && !ctx.importedFiles.has(file.path))
      if (!runs) continue
      out.push({
        id: `script:${file.path}`, kind: "script", label: file.path, nodes: [ctx.table.moduleOf(file.path).id],
        detector: "scripts", file: file.path, line: 1,
      })
    }
    return out
  },
}
