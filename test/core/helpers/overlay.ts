import { resolve } from "node:path"
import type { Overlay } from "../../../src/core/view/overlay.js"

/** The overlay that turns the tree at `root` (the current state) back into `before`: both are maps of project path -> content. */
export function overlayBack(root: string, before: Record<string, string>, after: Record<string, string>): Overlay {
  const abs = (path: string) => `${resolve(root).replace(/\\/g, "/")}/${path}`
  const earlier: Overlay["earlier"] = new Map()
  const absent: Overlay["absent"] = new Set()
  for (const [path, text] of Object.entries(before)) {
    if (!Object.hasOwn(after, path) || after[path] !== text) earlier.set(abs(path), Buffer.from(text))
  }
  for (const path of Object.keys(after)) if (!Object.hasOwn(before, path)) absent.add(abs(path))
  return { earlier, absent }
}
