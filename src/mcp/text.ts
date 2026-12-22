import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"
import type { FileInfo } from "../core/model.js"
import { decodeText, fileHash, sourceLineBreak } from "../core/view/disk.js"
import type { Version } from "./live.js"
import { textPage, type Fields } from "./page.js"
import { ToolProblem } from "./problem.js"
import type { Args } from "./schema.js"

export const projectPath = (path: string) => path.replaceAll("\\", "/").replace(/^\.\/(?=.)/, "")

/** Only the index supplies paths to open. A file or one of its parents could have become a link. */
export function sourcePath(physicalRoot: string, file: FileInfo) {
  const path = realpathSync.native(resolve(physicalRoot, file.path))
  const rel = relative(physicalRoot, path)
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) {
    throw new ToolProblem("Source is no longer inside the project. Repeat the call.")
  }
  return path
}

/** Keep the match visible on long lines. Offsets use UTF-16 columns just like TypeScript. */
function snippet(line: string, at: number, length: number) {
  const width = 240
  if (line.length <= width) return line
  const start = Math.max(0, Math.min(line.length - width, at - Math.floor((width - length) / 2)))
  const end = start + width
  const body = line.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "")
  return (start ? "…" : "") + body + (end < line.length ? "…" : "")
}

function verifiedBytes(physicalRoot: string, file: FileInfo) {
  const bytes = readFileSync(sourcePath(physicalRoot, file))
  if (fileHash(bytes) !== file.hash) throw new ToolProblem("The source changed during search. Repeat the call.")
  return bytes
}

export function textSearch({ index, sources }: Version, root: string, args: Args<"find">, header: Fields) {
  const { query, mode } = args
  return textPage(args, header, (start, limit) => {
    const path = args.path === undefined ? "." : projectPath(args.path).replace(/\/$/, "")
    const files = path === "." ? index.graph.files : index.graph.files.filter(f => f.path === path || f.path.startsWith(path + "/"))
    if (path !== "." && !files.length) throw new ToolProblem("Use an indexed project-relative file or directory in path.")
    const physicalRoot = realpathSync.native(root)
    const results = []
    let total = 0
    for (const file of files) {
      const cached = sources.get(file.path)
      const text = cached ?? decodeText(verifiedBytes(physicalRoot, file))
      if (!text.includes(query)) continue
      const lines = text.split(sourceLineBreak)
      let verified = cached === undefined
      for (let i = 0; i < lines.length; i++) {
        const at = lines[i].indexOf(query)
        if (at < 0) continue
        total++
        if (total <= start || results.length >= limit) continue
        // Counts can use the current index. Recheck each file we actually quote, once per page.
        if (!verified) {
          verifiedBytes(physicalRoot, file)
          verified = true
        }
        results.push({ type: "text", file: file.path, line: i + 1, column: at + 1,
          ...(mode === "text" && { text: snippet(lines[i], at, query.length) }) })
      }
    }
    return { total, results }
  })
}
