import ts from "typescript"
import { fileOperation, packageName } from "../graph/effects.js"
import { valueOfDeclaration } from "./commonjs.js"
import { importBindingOf, isRequireCall, isTypeOnlyAlias, memberChain, skipOuter } from "./nodes.js"
import type { ProgramBundle } from "./program.js"
import { isPackageSpecifier, type Resolver } from "./resolve.js"
import { accessedName } from "./unsure.js"

/** Recover the package owning a method signature. Use the innermost package, including in pnpm installs. */
export function declaringPackage(file: string): string | undefined {
  const path = file.replace(/\\/g, "/")
  const pos = path.lastIndexOf("/node_modules/")
  if (pos === -1) return undefined
  const [scope, name, ...tail] = path.slice(pos + "/node_modules/".length).split("/")
  if (scope === "@types" && name === "node") {
    const mod = tail.join("/").replace(/\.d\.[cm]?ts$/, "").replace(/\/index$/, "")
    return mod && mod !== "index" && !mod.startsWith("globals") ? "node:" + mod : undefined
  }
  if (scope === ".prisma" && name === "client") return "@prisma/client"
  const pkg = scope === "@types" ? (name.includes("__") ? "@" + name.replace("__", "/") : name)
    : scope.startsWith("@") ? scope + "/" + name : scope
  if (pkg === "express-serve-static-core") return "express"
  if (pkg === "undici-types") return "<global>"
  return pkg
}

const processMethods = new Set(["exit", "kill", "stdout.write", "stderr.write"])
function platform(root: string, method: string) {
  return ((root === "console" || root === "localStorage" || root === "sessionStorage") && !method.includes("."))
    || (root === "process" && processMethods.has(method))
    || (root === "navigator" && method === "sendBeacon")
}

type Origin = { module: string; source: "import" | "new" | "returned" }
type ExternalMethod = { module: string; name: string; knownReceiver: boolean }

/** No data flow through user code. A package factory may return an object implemented in the project. */
export function createMethodLookup(bundle: ProgramBundle, resolver: Resolver, projectFiles: Set<ts.SourceFile>,
  responses: ReadonlySet<ts.ParameterDeclaration>, localPackages: ReadonlySet<string>) {
  const { checker } = bundle
  const shadowsGlobal = (declaration: ts.Declaration) => {
    if (!projectFiles.has(declaration.getSourceFile())) return false
    // In a JS script TypeScript can give process a synthetic namespace declaration at the identifier
    // in process.env.KEY = value. A write to a property does not introduce a new binding for process.
    const p = declaration.parent
    return !(ts.isIdentifier(declaration) && (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p))
      && p.expression === declaration)
  }
  const pkgOf = (s: ts.Expression | undefined): Origin | undefined =>
    s && ts.isStringLiteralLike(s) && !localPackages.has(packageName(s.text)) && isPackageSpecifier(s, bundle, projectFiles)
      ? { module: s.text, source: "import" } : undefined
  const origin = (expr: ts.Expression, depth = 0): Origin | undefined => {
    if (depth > 12) return
    const e = skipOuter(expr)
    if (isRequireCall(e)) return pkgOf(e.arguments[0])
    if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
      if (e.expression.kind === ts.SyntaxKind.ImportKeyword) return pkgOf(e.arguments?.[0])
      const creator = origin(e.expression, depth + 1)
      if (creator) return { module: creator.module, source: ts.isNewExpression(e) && creator.source === "import" ? "new" : "returned" }
      return
    }
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isAwaitExpression(e)) {
      return origin(e.expression, depth + 1)
    }
    if (!ts.isIdentifier(e)) return
    const symbol = checker.getSymbolAtLocation(e)
    if (!symbol || isTypeOnlyAlias(symbol, checker)) return
    const imported = pkgOf(importBindingOf(e, checker)?.specifier)
    if (imported) return imported
    const { declarations, targets } = resolver.resolve(e)
    if (targets.length || declarations.length !== 1 || !projectFiles.has(declarations[0].getSourceFile())) return
    const value = valueOfDeclaration(declarations[0])
    return value && origin(value, depth + 1)
  }

  return (callee: ts.Expression, declarations: readonly ts.Declaration[]): ExternalMethod | undefined => {
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return
    const method = accessedName(callee)
    if (!method) return
    let root = skipOuter(callee.expression)
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isCallExpression(root)
      || ts.isNewExpression(root) || ts.isAwaitExpression(root)) root = skipOuter(root.expression)
    const chain = memberChain(callee)
    if (ts.isIdentifier(root)) {
      const bindings = checker.getSymbolAtLocation(root)?.declarations ?? []
      if (chain && platform(root.text, chain.members.join(".")) && !bindings.some(shadowsGlobal)) {
        return { module: "<global>", name: [root.text, ...chain.members].join("."), knownReceiver: true }
      }
      if (bindings.some(d => ts.isParameter(d) && responses.has(d)) && replyReceiver(callee.expression, root)) {
        return { module: "express", name: root.text + "." + method, knownReceiver: true }
      }
    }
    // Never serialize arguments or arbitrary expressions in the call name.
    const name = chain && ts.isIdentifier(chain.root) ? [chain.root.text, ...chain.members].join(".")
      : ts.isIdentifier(root) && root.text !== "require" ? root.text + "." + method : method
    if (declarations.length) {
      for (const d of declarations) {
        const file = d.getSourceFile()
        if (projectFiles.has(file) || bundle.program.isSourceFileDefaultLibrary(file)) continue
        const module = declaringPackage(file.fileName)
        if (module) return { module, name, knownReceiver: false }
      }
      return
    }
    const receiver = origin(callee.expression)
    if (receiver?.source === "returned" && fileOperation(receiver.module, method) === false) return
    if (receiver) return { module: receiver.module, name, knownReceiver: receiver.source === "new" }
  }
}

/** Chaining response setters keeps the response. An arbitrary property such as res.locals does not. */
function replyReceiver(receiver: ts.Expression, root: ts.Identifier): boolean {
  let current = skipOuter(receiver)
  while (ts.isCallExpression(current)) {
    const fn = skipOuter(current.expression)
    if (!ts.isPropertyAccessExpression(fn) && !ts.isElementAccessExpression(fn)) return false
    current = skipOuter(fn.expression)
  }
  return current === root
}
