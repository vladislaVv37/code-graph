import type { EntryPoint } from "../../model.js"
import { entryExports } from "./exports.js"
import type { EntryPointDetector } from "./types.js"

const HTTP = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])

function endpoint(local: string) {
  if (!/^(?:src\/)?(?:app|pages)\/.+\.[jt]sx?$/.test(local)) return
  const parts = local.replace(/^src\//, "").replace(/\.[jt]sx?$/, "").split("/")
  const first = parts.shift()
  if (first === "app") {
    const name = parts.pop()
    if (name !== "route" && name !== "page") return
    // Route groups and parallel slots add no URL segment. Intercepted and private paths are not endpoints.
    if (parts.some(p => p.startsWith("_") || /^\(\.{1,3}\)/.test(p))) return
    const path = "/" + parts.filter(p => !p.startsWith("@") && !/^\(.+\)$/.test(p)).join("/")
    return { path, handler: name === "route", method: "GET" }
  }
  if (first !== "pages" || !parts.length || (parts.length === 1 && /^_(app|document|error)$/.test(parts[0]))) return
  if (parts.at(-1) === "index") parts.pop()
  return { path: "/" + parts.join("/"), handler: false, method: parts[0] === "api" ? "ALL" : "GET" }
}

export const nextDetector: EntryPointDetector = {
  name: "next",
  detect(ctx) {
    const out: EntryPoint[] = []
    const { checker } = ctx.bundle
    for (const file of ctx.files) {
      const owner = ctx.packages.ofFile.get(file.path)!
      if (file.isTest) continue
      const route = endpoint(file.path.slice(owner.prefix.length))
      if (!route) continue
      const sf = ctx.bundle.sourceFile(file.path)
      for (const symbol of entryExports(sf, checker)) {
        const name = symbol.getName()
        if (route.handler ? !HTTP.has(name) : name !== "default") continue
        const nodes = ctx.resolver.resolveSymbol(symbol).targets.filter(n => n.kind === "function" || n.kind === "class")
        if (!nodes.length) continue
        // Standalone App Router sources may lack a manifest. A real exported handler also identifies
        // the package for the following script detector. Comments and type aliases cannot do that.
        if (route.handler) owner.next = true
        const method = route.handler ? name : route.method
        const label = method + " " + route.path
        const declaration = symbol.declarations?.find(d => d.getSourceFile() === sf)
        out.push({
          id: "route:" + label, kind: "route", label, nodes: nodes.map(n => n.id), detector: "next", file: file.path,
          line: declaration ? sf.getLineAndCharacterOfPosition(declaration.getStart(sf)).line + 1 : 1,
          meta: { method, path: route.path },
        })
      }
    }
    // A page can precede the handler that identified its package.
    return out.filter(entry => ctx.packages.ofFile.get(entry.file)!.next)
  },
}
