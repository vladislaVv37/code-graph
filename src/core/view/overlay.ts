import { viewKey } from "./disk.js"
import type { DirEntry, ProjectView } from "./types.js"

export interface Overlay {
  earlier: Map<string, Buffer | (() => Buffer | undefined)>   // absolute path -> the earlier content of a changed or deleted file, or how to get it on first use
  absent: Set<string>                                          // absolute paths that did not exist
}
export interface OverlayView extends ProjectView { touched(): string[] }   // the patched paths that were asked for, in the order of first use

/** The answer for a path the overlay does not patch: ask the base view. */
const BASE = Symbol("base")

const dirKey = (path: string): string => viewKey(path).replace(/\/+$/, "")

/**
 * The base view with the overlay on top: a path in `absent` does not exist; a path in `earlier` exists and reads as
 * that content (a thunk runs once; when it gives `undefined` the path reads as absent); anything else is the base.
 * A path in both under one key is in `earlier`: where names are not case-sensitive, a file renamed by case only is
 * absent under its new name and earlier under its old one, and it must be the earlier file, under its old name.
 * `dirExists` is true for a base folder and for any folder above an `earlier` path, also where an absent file stands
 * now. `readDir` lists the base entries without the absent files, plus the files and folders the `earlier` paths add.
 * An added entry takes the place of a base entry of the same key only when the two differ in kind, or when the
 * overlay records a case rename of that file or a containing folder. Otherwise the base entry stays, as the disk spells
 * it: git reports a file renamed by case on the disk alone under its old spelling, and the graphs of both states must
 * name it alike. Listing a folder and asking whether a folder exists never run a thunk: they follow what the overlay
 * declares.
 */
export function overlayView(base: ProjectView, overlay: Overlay): OverlayView {
  const earlier = new Map<string, { path: string; content: Buffer | (() => Buffer | undefined) | undefined }>()
  const root = dirKey(base.root)
  const replacedLinks = new Set<string>()
  // folder key -> name key -> the entry the earlier paths add to it
  const added = new Map<string, Map<string, DirEntry>>()
  for (const [path, content] of overlay.earlier) {
    const key = viewKey(path)
    earlier.set(key, { path, content })
    let child: DirEntry = { name: path.slice(path.replace(/\\/g, "/").lastIndexOf("/") + 1), kind: "file" }
    let at = path.replace(/\\/g, "/")
    for (let cut = at.lastIndexOf("/"); cut > 0; cut = at.lastIndexOf("/")) {
      at = at.slice(0, cut)
      const folder = viewKey(at)
      let entries = added.get(folder)
      if (!entries) {
        added.set(folder, (entries = new Map()))
        // A present-day link at an earlier directory must never supply children of the historical directory.
        if (folder.startsWith(root + "/") && base.isLink?.(at)) replacedLinks.add(folder)
      }
      const name = viewKey(child.name)
      if (entries.get(name)?.kind !== "dir") entries.set(name, child)
      child = { name: at.slice(at.lastIndexOf("/") + 1), kind: "dir" }
    }
  }
  const absent = new Map<string, string>()   // key -> the path as the overlay gives it
  const renamed = new Set<string>()
  for (const path of overlay.absent) {
    const key = viewKey(path)
    const old = earlier.get(key)
    if (!old) {
      absent.set(key, path)
      continue
    }
    // Git records only file paths. A case-only directory rename is visible in the pairs of file paths below it.
    const from = old.path.replace(/\\/g, "/").split("/")
    const to = path.replace(/\\/g, "/").split("/")
    for (let i = 0; i < from.length; i++) {
      if (from[i] !== to[i]) renamed.add(viewKey(from.slice(0, i + 1).join("/")))
    }
  }
  const underLink = (key: string) => {
    for (const link of replacedLinks) if (key === link || key.startsWith(link + "/")) return true
    return false
  }

  const touched: string[] = []
  const seen = new Set<string>()
  const touch = (key: string, path: string): void => {
    if (seen.has(key)) return
    seen.add(key)
    touched.push(path)
  }
  /** Whether the overlay patches the path; a patched path is recorded as asked for. */
  const isPatched = (key: string): boolean => {
    const path = absent.get(key) ?? earlier.get(key)?.path
    if (path === undefined) return false
    touch(key, path)
    return true
  }
  /** The content of a patched path (undefined: it does not exist), or BASE. */
  const contentOf = (path: string): Buffer | undefined | typeof BASE => {
    const key = viewKey(path)
    if (!isPatched(key)) return added.has(key) || underLink(key) ? undefined : BASE
    const entry = earlier.get(key)
    if (!entry) return undefined
    if (typeof entry.content === "function") entry.content = entry.content()
    return entry.content
  }

  return {
    root: base.root,
    touched: () => [...touched],
    realpath(path) {
      const key = dirKey(path)
      // A link on disk today cannot redirect an earlier file to a different source.
      if (earlier.has(key) || absent.has(key) || underLink(key)) return path
      return base.realpath?.(path) ?? path
    },
    readFile(path) {
      const content = contentOf(path)
      return content === BASE ? base.readFile(path) : content
    },
    fileSize(path) {
      const content = contentOf(path)
      return content === BASE ? base.fileSize(path) : content?.length
    },
    fileExists(path) {
      const content = contentOf(path)
      return content === BASE ? base.fileExists(path) : content !== undefined
    },
    // an earlier path is a file, never a folder; at an absent path only the earlier paths below it make a folder
    dirExists(path) {
      const key = dirKey(path)
      if (!isPatched(key)) return added.has(key) || (!underLink(key) && base.dirExists(path))
      return !earlier.has(key) && added.has(key)
    },
    readDir(path) {
      const key = dirKey(path)
      const patched = isPatched(key)
      if (patched && earlier.has(key)) return undefined
      // what stands at an absent path now is not part of the earlier state
      const listed = patched || underLink(key) ? undefined : base.readDir(path)
      const adds = added.get(key)
      if (listed === undefined && adds === undefined) return undefined
      const left = new Map(adds)
      const entries: DirEntry[] = []
      for (const entry of listed ?? []) {
        const name = viewKey(entry.name)
        const entryKey = `${key}/${name}`
        if (absent.has(entryKey)) continue
        const add = left.get(name)
        left.delete(name)
        entries.push(add !== undefined && (add.kind !== entry.kind || renamed.has(entryKey)) ? add : entry)
      }
      entries.push(...left.values())
      return entries
    },
  }
}
