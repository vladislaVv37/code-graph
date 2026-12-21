import ts from "typescript"
import { byCode } from "../../graph/index.js"
import type { EntryPoint, GraphNode } from "../../model.js"
import { createCommonJs, type CommonJs, type ModuleValue } from "../commonjs.js"
import { importBindingOf, isRequireCall, memberChain, skipOuter, wrapperArguments } from "../nodes.js"
import { forwardedReference } from "../resolve.js"
import type { DetectorContext, EntryPointDetector } from "./types.js"

const METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all"])

/** How many links (alias, `const a = b`, `module.exports = router`, export) the trace to a router variable follows. */
const MAX_STEPS = 8

type AnonymousFunction = ts.ArrowFunction | ts.FunctionExpression
// A fluent mount can start at an inline Router() with no variable. Each call site creates its own router.
type Router = ts.Symbol | ts.CallExpression
/** A handler as found: a node, or an anonymous function that is claimed once all routes are known. */
type Handler = { node: GraphNode } | { fn: AnonymousFunction }
/** `X.name(…)` */
type MemberCall = ts.CallExpression & { expression: ts.PropertyAccessExpression }

const isAnonymousFunction = (n: ts.Node): n is AnonymousFunction => ts.isArrowFunction(n) || ts.isFunctionExpression(n)
const isMemberCall = (e: ts.Node): e is MemberCall => ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)

/** A route declared in the code, before prefixes. */
interface RouteSite {
  method: string                    // in capitals
  path: string                      // as written
  router: Router | undefined        // the router the route is declared on, when it can be traced
  handlers: Handler[]
  file: string
  line: number                      // line of the method name
}

/** `parent.use(prefix, router)`: the router is mounted at `prefix` on `parent`. */
interface Mount { parent: Router | undefined; prefix: string }

/** A route path: a string or a template without substitutions that starts with `/`. */
function routePath(arg: ts.Expression | undefined): string | undefined {
  const e = arg && skipOuter(arg)
  return e && ts.isStringLiteralLike(e) && e.text.startsWith("/") ? e.text : undefined
}

/** The prefix without a trailing slash, then the path; the path `/` under a non-empty prefix is the prefix itself. */
export function joinRoutePath(prefix: string, path: string): string {
  const head = prefix.replace(/\/+$/, "")
  if (!head) return path
  return path === "/" ? head : head + path
}

/**
 * The variable that holds the value of an expression: an identifier, a property access, an element access with a
 * literal key, or `require("./x")` written in place, with or without `.default` or another export name. The trace
 * goes through imports, `module.exports = router`, `export default router`, named exports, shorthand properties and
 * `const a = b`, at most MAX_STEPS links. Where the compiler gives nothing (`require` and `exports` in a `.ts` file),
 * the module paths and the lookup of the CommonJS rule (commonjs.ts) take over. Undefined when the trace breaks off.
 */
function createRouterTracer(commonJs: CommonJs, checker: ts.TypeChecker): (expr: ts.Expression) => Router | undefined {
  const requiredModule = (call: ts.CallExpression): ts.Symbol | undefined => {
    const arg = call.arguments[0]
    return arg && ts.isStringLiteralLike(arg) ? checker.getSymbolAtLocation(arg) : undefined
  }
  const memberSymbol = (object: ts.Expression, key: ts.Node, name: string): ts.Symbol | undefined => {
    const found = checker.getSymbolAtLocation(key)
    if (found) return found
    const o = skipOuter(object)
    const module = isRequireCall(o) ? requiredModule(o) : undefined
    return module && checker.tryGetMemberInModuleExports(name, module)
  }
  const symbolOf = (expr: ts.Expression): ts.Symbol | undefined => {
    const e = skipOuter(expr)
    if (ts.isIdentifier(e)) return checker.getSymbolAtLocation(e)
    if (isRequireCall(e)) return requiredModule(e)
    if (ts.isPropertyAccessExpression(e)) return memberSymbol(e.expression, e.name, e.name.text)
    if (ts.isElementAccessExpression(e)) {
      const key = skipOuter(e.argumentExpression)
      return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? memberSymbol(e.expression, key, key.text) : undefined
    }
    return undefined
  }

  /** The expression a declaration takes its value from: `const a = b`, `const a = require("./x")`, `export default b`, … */
  const heldReference = (d: ts.Declaration): ts.Expression | undefined => {
    const forwarded = forwardedReference(d)
    if (forwarded) return forwarded
    const assignment = ts.isBinaryExpression(d) ? d
      : d.parent && ts.isBinaryExpression(d.parent) && d.parent.left === (d as ts.Node) ? d.parent : undefined
    const value = ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) ? d.initializer
      : ts.isExportAssignment(d) ? d.expression : assignment?.right
    const init = value && skipOuter(value)
    return init && ts.isCallExpression(init) ? init : undefined
  }

  type Seen = Set<ts.Symbol | ts.Declaration>

  /** The router variable an expression traces to: through its symbol, else through its CommonJS module path. */
  const trace = (expr: ts.Expression, steps: number, seen: Seen): Router | undefined => {
    if (steps > MAX_STEPS) return undefined
    let base = skipOuter(expr)
    while (isMemberCall(base) && (base.expression.name.text === "use" || METHODS.has(base.expression.name.text))) {
      base = skipOuter(base.expression.expression)
    }
    if (ts.isCallExpression(base) && !isRequireCall(base)) return base
    const symbol = symbolOf(base)
    if (symbol) return follow(symbol, steps, seen)
    const path = commonJs.pathOf(base)
    return path && traceValues(commonJs.lookup(path, steps, MAX_STEPS), seen)
  }

  /** The first value of a CommonJS lookup that traces to a router variable. */
  const traceValues = (values: ModuleValue[], seen: Seen): Router | undefined => {
    for (const v of values) {
      let found: Router | undefined
      if ("symbol" in v) found = follow(v.symbol, v.steps, seen)
      else if (!seen.has(v.declaration)) {
        // an assignment read from the text: `module.exports = router`, `exports.admin = admin`
        seen.add(v.declaration)
        const ref = heldReference(v.declaration)
        found = ref && trace(ref, v.steps + 1, seen)
      }
      if (found) return found
    }
    return undefined
  }

  /** A name bound by an import or `require` that the compiler does not follow: the lookup of the CommonJS rule. */
  const traceBinding = (d: ts.Declaration, steps: number, seen: Seen): Router | undefined => {
    const path = commonJs.pathOfBinding(d)
    return path && traceValues(commonJs.lookup(path, steps, MAX_STEPS), seen)
  }

  const follow = (symbol: ts.Symbol, steps: number, seen: Seen): Router | undefined => {
    if (steps > MAX_STEPS || seen.has(symbol)) return undefined
    seen.add(symbol)
    if (symbol.flags & ts.SymbolFlags.Alias) {
      const aliased = checker.getAliasedSymbol(symbol)
      const found = aliased !== symbol && aliased.declarations?.length ? follow(aliased, steps + 1, seen) : undefined
      if (found) return found
      for (const d of symbol.declarations ?? []) {
        const byRule = traceBinding(d, steps, seen)
        if (byRule) return byRule
      }
      return undefined
    }
    const declarations = symbol.declarations ?? []
    if (declarations.some(ts.isSourceFile)) {
      // a module: the value of its `module.exports = …` or `export = …`
      const value = symbol.exports?.get(ts.InternalSymbolName.ExportEquals)
      return value && follow(value, steps + 1, seen)
    }
    for (const d of declarations) {
      if (ts.isShorthandPropertyAssignment(d)) {
        const value = checker.getShorthandAssignmentValueSymbol(d)
        return value && follow(value, steps + 1, seen)
      }
      const ref = heldReference(d)
      if (ref) return trace(ref, steps + 1, seen)
      const byRule = traceBinding(d, steps, seen)   // `const { admin } = require("./named")` in a `.ts` file
      if (byRule) return byRule
    }
    return symbol   // the value is made here (`express()`, `Router()`): this is the router variable
  }

  return (expr) => trace(expr, 0, new Set())
}

/**
 * The `express` detector: one `route` entry point per method and full path of `X.verb(path, …handlers)` and of
 * `X.route(path).verb(…handlers)`. Prefixes come from `Y.use(prefix, …, R)` when `R` traces to the router variable;
 * they compose through nested mounts. Anonymous handlers are claimed as nodes named `<label>`. Test files are skipped.
 */
export const expressDetector: EntryPointDetector = {
  name: "express",
  detect(ctx: DetectorContext): EntryPoint[] {
    const projectFiles = new Set(ctx.files.map((f) => ctx.bundle.sourceFile(f.path)))
    const routerOf = createRouterTracer(createCommonJs(ctx.bundle, projectFiles), ctx.bundle.checker)
    const nodesOf = (e: ts.Expression): Handler[] => ctx.resolver.resolve(e).targets.map((node) => ({ node }))

    /** A call among the handler arguments: a bound method, or a project function and what its arguments hold. */
    const callHandlers = (call: ts.CallExpression): Handler[] => {
      const callee = skipOuter(call.expression)
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "bind") {
        const bound = nodesOf(callee.expression)
        if (bound.length > 0) return bound
      }
      const found = nodesOf(callee)
      const { fn, refs } = wrapperArguments(call)
      const inner: ts.Expression[] = fn ? [fn, ...refs] : [...refs]
      inner.sort((a, b) => a.getStart() - b.getStart())
      for (const e of inner) found.push(...(isAnonymousFunction(e) ? [{ fn: e }] : nodesOf(e)))
      return found
    }
    const handlersOf = (args: readonly ts.Expression[], out: Handler[] = []): Handler[] => {
      for (const a of args) {
        const e = skipOuter(a)
        if (ts.isArrayLiteralExpression(e)) handlersOf(e.elements, out)
        else if (isAnonymousFunction(e)) out.push({ fn: e })
        else if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) out.push(...nodesOf(e))
        else if (ts.isCallExpression(e)) out.push(...callHandlers(e))
      }
      return out
    }

    const sites: RouteSite[] = []
    const mounts = new Map<Router, Mount[]>()
    // Keep the parameter declaration itself. A nested scope can reuse its spelling for a different object.
    const markResponses = (handlers: Handler[]) => {
      for (const h of handlers) {
        const fn = "fn" in h ? h.fn : ctx.table.signatureOf(h.node)
        if (!fn) continue
        const params = fn.parameters.filter(p => !(ts.isIdentifier(p.name) && p.name.text === "this"))
        const reply = params[params.length === 4 ? 2 : 1]
        if (reply && ts.isIdentifier(reply.name)) ctx.responseParameters?.add(reply)
      }
    }
    // A use() on an arbitrary plugin host is not Express middleware. Look for the same router at a
    // route, a parent of a mounted router, or a known Express factory. Include unbound names in snippets.
    type Owner = Router | string
    const applications = new Set<Owner>()
    const middleware: { owner: Owner; args: readonly ts.Expression[] }[] = []
    const ownerOf = (receiver: ts.Expression, router: Router | undefined): Owner | undefined => {
      if (router) return router
      const root = skipOuter(receiver)
      return ts.isIdentifier(root) ? root.getSourceFile().fileName + "#" + root.text : undefined
    }
    const expressFactory = (router: Router | undefined) => {
      if (!router || !("expression" in router)) return false
      const root = memberChain(router.expression)?.root
      const spec = root && (ts.isIdentifier(root) ? importBindingOf(root, ctx.bundle.checker)?.specifier : root.arguments[0])
      return spec && ts.isStringLiteralLike(spec) && spec.text === "express"
    }
    // test files are not read: their routes are no entry points and their `use` calls are no mounts
    const files = ctx.files.filter((f) => !f.isTest).sort((a, b) => byCode(a.path, b.path))
    for (const file of files) {
      const sf = ctx.bundle.sourceFile(file.path)
      const onRoute = (call: MemberCall): void => {
        let receiver = skipOuter(call.expression.expression)
        // `app.get(…).post(…)` and `r.route(path).get(…).delete(…)`: the earlier method calls return the same object
        while (isMemberCall(receiver) && METHODS.has(receiver.expression.name.text)) receiver = skipOuter(receiver.expression.expression)
        const chain = isMemberCall(receiver) && receiver.expression.name.text === "route" ? receiver : undefined
        const chainPath = chain && routePath(chain.arguments[0])
        const path = chainPath ?? routePath(call.arguments[0])
        if (path === undefined) return
        const handlers = handlersOf(chainPath !== undefined ? call.arguments : call.arguments.slice(1))
        if (handlers.length === 0) return
        const base = chainPath !== undefined ? chain!.expression.expression : receiver
        const router = routerOf(base)
        const owner = ownerOf(base, router)
        if (owner) applications.add(owner)
        markResponses(handlers)
        sites.push({
          method: call.expression.name.text.toUpperCase(), path, handlers, file: file.path, router,
          line: sf.getLineAndCharacterOfPosition(call.expression.name.getStart(sf)).line + 1,
        })
      }
      const onUse = (call: MemberCall): void => {
        const first = call.arguments[0] && skipOuter(call.arguments[0])
        const prefix = routePath(first)
        if (prefix === undefined && first && ts.isStringLiteralLike(first)) return   // not a path we understand
        const parent = routerOf(call.expression.expression)
        const owner = ownerOf(call.expression.expression, parent)
        if (owner) {
          if (expressFactory(parent)) applications.add(owner)
          middleware.push({ owner, args: prefix !== undefined ? call.arguments.slice(1) : call.arguments })
        }
        const mount = (args: readonly ts.Expression[]): void => {
          for (const a of args) {
            const e = skipOuter(a)
            if (ts.isArrayLiteralExpression(e)) mount(e.elements)
            else {
              const router = routerOf(e)
              if (router) mounts.set(router, [...(mounts.get(router) ?? []), { parent, prefix: prefix ?? "" }])
            }
          }
        }
        mount(prefix !== undefined ? call.arguments.slice(1) : call.arguments)
      }
      const visit = (n: ts.Node): void => {
        if (isMemberCall(n)) {
          const name = n.expression.name.text
          if (METHODS.has(name)) onRoute(n)
          else if (name === "use") onUse(n)
        }
        ts.forEachChild(n, visit)
      }
      ts.forEachChild(sf, visit)
    }

    for (const owner of applications) {
      if (typeof owner !== "string") for (const { parent } of mounts.get(owner) ?? []) if (parent) applications.add(parent)
    }
    for (const { owner, args } of middleware) if (applications.has(owner)) markResponses(handlersOf(args))

    // every chain of mounts up to a router that is mounted nowhere; a cycle stops the walk
    const prefixesOf = (router: Router | undefined, walking: Set<Router>): string[] => {
      const list = router && mounts.get(router)
      if (!router || !list) return [""]
      walking.add(router)
      const out = new Set<string>()
      for (const m of list) {
        if (m.parent && walking.has(m.parent)) continue
        for (const p of prefixesOf(m.parent, walking)) out.add(joinRoutePath(p, m.prefix))
      }
      walking.delete(router)
      return out.size > 0 ? [...out].sort(byCode) : [""]
    }

    // a repeated label keeps the same id here: runDetectors numbers it after the merge, against all ids
    const routes: { id: string; label: string; path: string; site: RouteSite }[] = []
    for (const site of sites) {
      for (const prefix of prefixesOf(site.router, new Set())) {
        const path = joinRoutePath(prefix, site.path)
        const label = `${site.method} ${path}`
        routes.push({ id: `route:${label}`, label, path, site })
      }
    }

    // claims come after all routes are known: a function that serves several routes is named after the smallest
    // label (an id is `route:<label>` here; the registry tells routes with one label apart later, so which of them
    // names the function does not matter)
    const nameOf = new Map<AnonymousFunction, { id: string; label: string }>()
    for (const route of routes) {
      for (const h of route.site.handlers) {
        if (!("fn" in h)) continue
        const best = nameOf.get(h.fn)
        if (!best || byCode(route.id, best.id) < 0) nameOf.set(h.fn, route)
      }
    }
    const rank = new Map(files.map((f, i) => [ctx.bundle.sourceFile(f.path), i]))
    const claimed = new Map<AnonymousFunction, GraphNode>()
    const inFileOrder = [...nameOf.keys()].sort((a, b) =>
      rank.get(a.getSourceFile())! - rank.get(b.getSourceFile())! || a.getStart() - b.getStart())
    for (const fn of inFileOrder) claimed.set(fn, ctx.table.claimAnonymous(fn, `<${nameOf.get(fn)!.label}>`))

    // ids are read only now: a claim may rename named functions nested in the claimed one
    return routes.map(({ id, label, path, site }) => ({
      id, kind: "route", label,
      nodes: [...new Set(site.handlers.map((h) => ("fn" in h ? claimed.get(h.fn)! : h.node)))].map((n) => n.id),
      detector: "express", file: site.file, line: site.line,
      meta: { method: site.method, path },
    }))
  },
}
