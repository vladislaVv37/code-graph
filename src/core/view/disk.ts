import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync, statSync, type Stats } from "node:fs"
import { resolve } from "node:path"
import ts from "typescript"
import type { DirEntry, ProjectView } from "./types.js"

/** Git may keep LF when the worktree has CRLF. Preserve every other byte, including invalid UTF-8. */
export function fileHash(bytes: Buffer): string {
  const hash = createHash("sha1")
  if (bytes.includes("\r\n") && !bytes.includes(0)) hash.update(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1")
  else hash.update(bytes)
  return hash.digest("hex")
}

/** Text of a file as the compiler reads it: UTF-16 with a byte order mark is decoded, a UTF-8 byte order mark is dropped. */
export function decodeText(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // big-endian: swapped on a copy (a view may hand out the same buffer again); an odd last byte is dropped, as the compiler does
    const body = Buffer.from(bytes.subarray(2, bytes.length & ~1))
    return body.swap16().toString("utf16le")
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le", 2)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.toString("utf8", 3)
  return bytes.toString("utf8")
}

/** Line boundaries used by TypeScript. CRLF is one break. */
export const sourceLineBreak = /\r\n?|[\n\u2028\u2029]/

/** A path as the views key it: "/" separators, lower-cased where file names are not case-sensitive. */
export function viewKey(path: string): string {
  const slashed = path.replace(/\\/g, "/")
  return ts.sys.useCaseSensitiveFileNames ? slashed : slashed.toLowerCase()
}

const statOf = (path: string): Stats | undefined => {
  try {
    return statSync(path, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
}

const realpath = (path: string) => (ts.sys.realpath?.(path) ?? path).replace(/\\/g, "/")

/** The project folder as it is on disk. A symbolic link is listed as "other", as the scan has always seen it. */
export function diskView(rootDir: string): ProjectView {
  const root = resolve(rootDir).replace(/\\/g, "/").replace(/\/$/, "")
  let physical: string | undefined
  return {
    root,
    realpath(path) {
      // TypeScript follows package links. Its resolved path must still use the root shared by the scan and the overlay.
      physical ??= realpath(root + "/").replace(/\/$/, "")
      const target = realpath(path)
      if (root === physical) return target
      const prefix = viewKey(physical), key = viewKey(target)
      return key === prefix || key.startsWith(prefix + "/") ? root + target.slice(physical.length) : target
    },
    readFile(path) {
      try {
        return readFileSync(path)
      } catch {
        return undefined
      }
    },
    fileSize(path) {
      const stats = statOf(path)
      return stats?.isFile() ? stats.size : undefined
    },
    fileExists: (path) => statOf(path)?.isFile() ?? false,
    dirExists: (path) => statOf(path)?.isDirectory() ?? false,
    isLink(path) {
      try {
        return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
      } catch {
        return false
      }
    },
    readDir(path) {
      try {
        return readdirSync(path, { withFileTypes: true }).map((e): DirEntry =>
          ({ name: e.name, kind: e.isDirectory() ? "dir" : e.isFile() ? "file" : "other" }))
      } catch {
        return undefined
      }
    },
  }
}
