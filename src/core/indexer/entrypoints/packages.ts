import picomatch from "picomatch"
import type { ProjectView } from "../../view/types.js"
import { withoutBom } from "../projectConfig.js"
import type { ScannedFile } from "../scan.js"
import { projectPath } from "./types.js"

type Manifest = Record<string, unknown>
export interface PackageInfo {
  prefix: string // project-relative with a trailing slash, or "" for the root
  manifest: Manifest | null
  next: boolean
}
export interface Packages { all: PackageInfo[]; ofFile: Map<string, PackageInfo> }

export function readPackageJson(view: ProjectView, prefix = ""): Manifest | null {
  const bytes = view.readFile(view.root + "/" + prefix + "package.json")
  if (bytes === undefined) return null
  try {
    const raw: unknown = JSON.parse(withoutBom(bytes.toString("utf8")))
    return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Manifest : null
  } catch {
    return null
  }
}

/** Read only the top-level packages list. Do not interpret other YAML (overrides, catalogs, etc.) as globs. */
function pnpmGlobs(text: string): string[] | undefined {
  const lines = withoutBom(text).split(/\r?\n/)
  const at = lines.findIndex(line => /^packages\s*:/.test(line))
  if (at < 0) return
  const inline = lines[at].slice(lines[at].indexOf(":") + 1).trim()
  const globs: string[] = []
  const add = (raw: string) => {
    const part = raw.replace(/\s+#.*$/, "").trim().replace(/^(['"])(.*)\1$/, "$2")
    if (part) globs.push(part)
  }
  const list = /^\[(.*)\]\s*(?:#.*)?$/.exec(inline)
  if (list) {
    for (const part of list[1].match(/'[^']*'|"[^"]*"|[^,\s]+/g) ?? []) add(part)
  } else for (const line of lines.slice(at + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue
    const item = /^\s*-\s+(.+)/.exec(line)
    if (!item) break
    add(item[1])
  }
  return globs
}

/** Candidates come from the scan, so ignored folders and links are never visited to discover manifests. */
export function packagesOf(view: ProjectView, files: readonly ScannedFile[]): Packages {
  const manifest = readPackageJson(view)
  const workspace = manifest?.workspaces
  const list = Array.isArray(workspace) ? workspace : (workspace as { packages?: unknown } | undefined)?.packages
  const globs = pnpmGlobs(view.readFile(view.root + "/pnpm-workspace.yaml")?.toString("utf8") ?? "")
    ?? (Array.isArray(list) ? list.filter((v): v is string => typeof v === "string" && !!v) : ["packages/*"])
  const patterns = globs.map(g => g.replace(/^(?:\.\/)+|\/+$/g, ""))
  const includes = picomatch(patterns.filter(g => g && !g.startsWith("!")))
  const excludes = picomatch(patterns.filter(g => g.startsWith("!") && g.length > 1).map(g => projectPath(g.slice(1))))
  const make = (prefix: string, pkg: Manifest | null): PackageInfo => {
    const next = ["dependencies", "devDependencies", "peerDependencies"].some(key => {
      const deps = pkg?.[key]
      return deps !== null && typeof deps === "object" && Object.hasOwn(deps, "next")
    }) || ["js", "ts", "mjs", "cjs"].some(ext => view.fileExists(view.root + "/" + prefix + "next.config." + ext))
    return { prefix, manifest: pkg, next }
  }
  const root = make("", manifest)
  const all = [root], ofFile = new Map<string, PackageInfo>()
  const owners = new Map<string, PackageInfo>([["", root]])
  for (const file of files) {
    let owner = root, folder = ""
    for (const part of file.path.split("/").slice(0, -1)) {
      folder = folder ? folder + "/" + part : part
      const known = owners.get(folder)
      if (known) { owner = known; continue }
      if (includes(folder) && !excludes(folder)) {
        const child = readPackageJson(view, folder + "/")
        if (child) {
          owner = make(folder + "/", child)
          all.push(owner)
        }
      }
      owners.set(folder, owner)
    }
    ofFile.set(file.path, owner)
  }
  return { all, ofFile }
}

export function localPath(path: string): string | undefined {
  const local = projectPath(path)
  return /^(?:\.\.(?:\/|$)|\/|[A-Za-z]:)/.test(local) ? undefined : local
}
