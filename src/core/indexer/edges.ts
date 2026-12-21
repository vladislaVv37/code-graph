import ts from "typescript"
import { byCode } from "../graph/index.js"
import type { CallSites, EdgeKind, ExternalCall, GraphEdge, GraphNode, UnresolvedCalls } from "../model.js"
import { valueOfDeclaration } from "./commonjs.js"
import { createMethodLookup } from "./external.js"
import { filesThatRun, isMissingImport, runsCodeOnLoad, type ImportLink, type ImportSites } from "./imports.js"
import {
  importBindingOf, isExportList, isExportsTarget, isRequireCall, isTypeOnlyAlias, memberChain, outermost, skipOuter, type ImportBinding,
  type NodeTable,
} from "./nodes.js"
import type { ProgramBundle } from "./program.js"
import { isPackageSpecifier, isUnlinkedTarget, type Resolver } from "./resolve.js"
import type { ScannedFile } from "./scan.js"
import { accessedName, dispatchTargets, isBuiltinMethodName, MAX_NAME_MATCH_CANDIDATES, memberCandidates } from "./unsure.js"

export interface EdgeResult {
  edges: GraphEdge[]
  unresolved: UnresolvedCalls[]
  callSites: CallSites[]
  counters: { dynamicCalls: number; unresolvedMemberCalls: number; unlinkedReferences: number }
}

/** Members of Function.prototype that call or hand on the function they are taken from. */
const FUNCTION_MEMBERS = new Set(["call", "apply", "bind"])

const isLiteralKey = (e: ts.Expression): e is ts.StringLiteralLike | ts.NumericLiteral =>
  ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)

/** The name, label or key that a node introduces (`function f`, `{ f: … }`, `f:` label), as opposed to a value it reads. */
function isNameOf(parent: ts.Node, n: ts.Node): boolean {
  const p = parent as { name?: ts.Node; propertyName?: ts.Node; label?: ts.Node }
  return p.name === n || p.propertyName === n || p.label === n
}

const isAssignment = (p: ts.Node): p is ts.BinaryExpression =>
  ts.isBinaryExpression(p) && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment

/** True when an identifier or property access reads a value that a `ref` edge may stand for. */
function isValueReference(n: ts.Identifier | ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.CallExpression): boolean {
  if (isNameOf(n.parent, n) || ts.isQualifiedName(n.parent)) return false
  const top = outermost(n)
  const p = top.parent
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === top) return false        // the callee: a call
  if (ts.isTaggedTemplateExpression(p) && p.tag === top) return false
  if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === top) return false
  if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === top) return false // the receiver
  if (isAssignment(p) && p.left === top) return false                                               // written, not read
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && isExportsTarget(p.left)) return false // exports.f = f
  if (ts.isExportAssignment(p)) return false                                                        // export default f
  if (ts.isPropertyAssignment(p) && p.initializer === top && ts.isObjectLiteralExpression(p.parent) && isExportList(p.parent)) return false
  if (ts.isCallExpression(n) && (ts.isExpressionStatement(p) || (ts.isVariableDeclaration(p) && p.initializer === top))) return false
  // the binding of a require: `const h = require("./x").h`
  if (ts.isVariableDeclaration(p) && p.initializer === top && ts.isPropertyAccessExpression(n)) {
    const chain = memberChain(n)
    if (chain && isRequireCall(chain.root)) return false
  }
  return true
}

/** Destructuring assignment target: `({ a } = obj)`. */
function isAssignedPattern(lit: ts.ObjectLiteralExpression): boolean {
  const top = outermost(lit)
  return ts.isBinaryExpression(top.parent) && top.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && top.parent.left === top
}

/** JSX tag of a DOM element (`<div>`, `<my-el>`): not a project function. */
const isIntrinsicTag = (tag: ts.JsxTagNameExpression): boolean =>
  ts.isJsxNamespacedName(tag) || (ts.isIdentifier(tag) && (/^[a-z]/.test(tag.text) || tag.text.includes("-")))

/**
 * `call`, `ref`, `read` and `import` edges, sure and unsure, and the
 * name-only calls that gave no edge (`Graph.unresolved`); one traversal per file.
 * Also sets `externalCalls` and `dynamicCalls` of every node in the table.
 * A call, `new`, JSX element or tagged template is classified in this order: it resolves to nodes → sure edges, plus
 * `dispatch` edges to the overrides of the target. Members without a node (signatures, abstract methods) give
 * `dispatch` edges to implementations in classes and typed object literals. If the root is bound to an import of a
 * project file that was not found → nothing, counted nowhere; `f.call/apply/bind(…)` on a project function f →
 * `call` (bind: `ref`) edges to f; its root is bound to an import of a package → external call; a called identifier
 * declared only outside the project (standard library, installed types) → external call of "<global>"; its target
 * holds a value made by project code (isUnlinkedTarget) → unlinked reference; a method call without a symbol → name
 * match (`name-match` edges, or an unresolved member call); anything else → nothing.
 * `imports` give `import` edges to the module node of the imported file when that file runs code on load, itself or
 * through the files it loads when it is loaded (every link that is not in `lazy`). Each site of such a link
 * (collectImports) gives an edge: an import or export declaration from the module node of the importing file, a
 * `require(…)` or `import(…)` call from the node that holds the call, so that a load inside a function belongs to
 * that function.
 */
export function collectEdges(bundle: ProgramBundle, table: NodeTable, resolver: Resolver, files: ScannedFile[],
  imports: ImportLink[], sites: ReadonlyMap<ImportLink, ImportSites>, lazy: ReadonlySet<ImportLink>,
  responses: ReadonlySet<ts.ParameterDeclaration>, localPackages: ReadonlySet<string>): EdgeResult {
  const { checker } = bundle
  const projectFiles = new Set(files.map((f) => bundle.sourceFile(f.path)))
  const externalMethod = createMethodLookup(bundle, resolver, projectFiles, responses, localPackages)
  const edges = new Map<string, { edge: GraphEdge; lines: Set<number> }>()
  const externals = new Map<GraphNode, Map<string, ExternalCall>>()
  const dynamic = new Map<GraphNode, number>()
  const dropped = new Map<string, { record: UnresolvedCalls; sites: Map<string, UnresolvedCalls["sites"][number]> }>()
  const counters = { dynamicCalls: 0, unresolvedMemberCalls: 0, unlinkedReferences: 0 }
  const locations = new Map<string, CallSites>()
  const record = (file: string, kind: "dynamic" | "unlinked" | "unresolved", line: number) => {
    let group = locations.get(file)
    if (!group) locations.set(file, group = { file })
    ;(group[kind] ??= []).push(line)
  }
  let members: Map<string, GraphNode[]> | undefined

  /** The import or `require(…)` the root of `a.b.c` is bound to. */
  const rootBinding = (chain: NonNullable<ReturnType<typeof memberChain>>): ImportBinding | undefined => {
    if (ts.isIdentifier(chain.root)) return importBindingOf(chain.root, checker)
    const arg = chain.root.arguments[0]
    return { specifier: arg && ts.isStringLiteralLike(arg) ? arg : undefined, path: [] }
  }

  const externalOf = (callee: ts.Expression): Pick<ExternalCall, "name" | "module"> | undefined => {
    const chain = memberChain(callee)
    const binding = chain && rootBinding(chain)
    if (!chain || !binding?.specifier || !isPackageSpecifier(binding.specifier, bundle, projectFiles)) return undefined
    return { module: binding.specifier.text, name: [...binding.path, ...chain.members].join(".") || "default" }
  }

  /** The root of the callee is bound to an import of a project file that was not found. */
  const throughMissingImport = (callee: ts.Expression): boolean => {
    const chain = memberChain(callee)
    const specifier = chain && rootBinding(chain)?.specifier
    return specifier !== undefined && isMissingImport(specifier, bundle)
  }

  const outsideProject = (d: ts.Declaration) => !projectFiles.has(d.getSourceFile())

  /** A global declared only outside the project: the standard library or installed type packages. */
  const isExternalGlobal = (id: ts.Identifier): boolean => {
    const declarations = checker.getSymbolAtLocation(id)?.declarations ?? []
    return declarations.length > 0 && declarations.every(outsideProject)
  }

  const lineOf = (n: ts.Node) => {
    const sf = n.getSourceFile()
    return sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  }

  const edgeKey = (from: GraphNode, to: GraphNode, kind: EdgeKind, certainty: GraphEdge["certainty"]) =>
    `${from.id}\n${to.id}\n${kind}\n${certainty}`

  /** One edge per (from, to, kind, certainty); an unsure edge has a reason, and `dispatch` wins over `name-match`. */
  const addEdge = (from: GraphNode, to: GraphNode, kind: EdgeKind, line: number, reason?: GraphEdge["reason"]): void => {
    const certainty = reason ? "unsure" : "sure"
    const key = edgeKey(from, to, kind, certainty)
    let entry = edges.get(key)
    if (!entry) {
      entry = { edge: { from: from.id, to: to.id, kind, certainty, ...(reason ? { reason } : {}), lines: [] }, lines: new Set() }
      edges.set(key, entry)
    } else if (reason === "dispatch") entry.edge.reason = reason
    entry.lines.add(line)
  }

  const addExternal = (from: GraphNode, call: Pick<ExternalCall, "module" | "name">, line: number): void => {
    let calls = externals.get(from)
    if (!calls) externals.set(from, (calls = new Map()))
    const key = `${call.module}\n${call.name}`
    const existing = calls.get(key)
    if (!existing) calls.set(key, { module: call.module, name: call.name, count: 1, lines: [line] })
    else {
      existing.count++
      // Nested calls are visited outside in. Keep the first distinct source lines even in a fluent chain.
      const lines = existing.lines
      if ((lines.length < 20 || line < lines[19]) && !lines.includes(line)) {
        lines.push(line)
        lines.sort((a, b) => a - b)
        if (lines.length > 20) lines.pop()
      }
    }
  }

  const addDynamic = (site: ts.Node): void => {
    const from = table.enclosing(site)
    dynamic.set(from, (dynamic.get(from) ?? 0) + 1)
    counters.dynamicCalls++
    record(from.file, "dynamic", lineOf(site))
  }

  /** A name-only method call `x.name()`: unsure `name-match` edges, or a dropped call that is counted. */
  const onNameMatch = (from: GraphNode, name: string, line: number): void => {
    members ??= memberCandidates(table, bundle)
    const candidates = members.get(name) ?? []
    const builtin = candidates.length > 0 && isBuiltinMethodName(name, bundle)
    if (candidates.length > 0 && !builtin && candidates.length <= MAX_NAME_MATCH_CANDIDATES) {
      for (const to of candidates) addEdge(from, to, "call", line, "name-match")
      return
    }
    counters.unresolvedMemberCalls++
    record(from.file, "unresolved", line)
    if (candidates.length === 0) return
    let entry = dropped.get(name)
    if (!entry) {
      const record: UnresolvedCalls = {
        name, reason: builtin ? "builtin-name" : "too-many-candidates", candidates: candidates.map((c) => c.id), sites: [],
      }
      dropped.set(name, (entry = { record, sites: new Map() }))
    }
    entry.sites.set(`${from.id}\n${line}`, { from: from.id, line })
  }

  // A type-only binding can still resolve to a real value in TypeScript, even next to a value import.
  const hasRuntimeBinding = (site: ts.Node): boolean => {
    let root = site
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = skipOuter(root.expression)
    if (isRequireCall(root)) return true
    const symbol = ts.isShorthandPropertyAssignment(root) ? checker.getShorthandAssignmentValueSymbol(root)
      : ts.isIdentifier(root) ? checker.getSymbolAtLocation(root) : undefined
    if (!symbol?.declarations?.some(d => d.getSourceFile() === site.getSourceFile())) return false
    return !isTypeOnlyAlias(symbol, checker)
  }

  // Only a use of an imported value links its reader to the defining module. A declaration can be
  // reached through a re-export. A shared script global, a type and a local variable do not qualify.
  const readData = (site: ts.Node, declarations: readonly ts.Declaration[], receiver = false): void => {
    const sf = site.getSourceFile()
    if (!loaders.has(sf)) return
    for (const d of declarations) {
      if (sf === d.getSourceFile() || !loaded.has(d.getSourceFile())) continue
      const assignment = ts.isBinaryExpression(d) ? d : d.parent && ts.isBinaryExpression(d.parent) ? d.parent : undefined
      if (!ts.isVariableDeclaration(d) && !ts.isExportAssignment(d) && !ts.isPropertyAssignment(d)
        && !ts.isEnumMember(d) && !ts.isEnumDeclaration(d) && !(assignment && isExportsTarget(assignment.left))) continue
      if (receiver) {
        // xs[i], xs.at(-1), message.length: the property belongs to the library or has no symbol.
        // Do not infer a data dependency for a method on a service, a factory result or an instance.
        const value = valueOfDeclaration(d)
        const init = value && skipOuter(value)
        if (!init || !(ts.isLiteralExpression(init) || ts.isArrayLiteralExpression(init) || ts.isTemplateExpression(init)
          || (ts.isElementAccessExpression(site) && ts.isObjectLiteralExpression(init)))) continue
      }
      const to = table.enclosing(d)
      if (to.kind !== "module" || !hasRuntimeBinding(site)) continue
      const from = table.enclosing(site)
      if (!edges.has(edgeKey(from, to, "import", "sure"))) addEdge(from, to, "read", lineOf(site))
    }
  }

  const readReceiver = (expr: ts.Expression, declarations: readonly ts.Declaration[]): void => {
    if (!ts.isElementAccessExpression(expr) && !ts.isPropertyAccessExpression(expr)) return
    if (!ts.isElementAccessExpression(expr) && !declarations.some(d => bundle.program.isSourceFileDefaultLibrary(d.getSourceFile()))) return
    const receiver = resolver.resolve(skipOuter(expr.expression))
    if (!receiver.targets.length) readData(expr, receiver.declarations, true)
  }

  /** A call, `new`, JSX element or tagged template whose target is `callee`. */
  const onCallSite = (site: ts.Node, callee: ts.Expression, isMethodCall: boolean): void => {
    const from = table.enclosing(site)
    const marker = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isElementAccessExpression(callee) ? callee.argumentExpression : callee
    const line = lineOf(marker)
    const resolution = resolver.resolve(callee)
    const throughSuper = (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
      && skipOuter(callee.expression).kind === ts.SyntaxKind.SuperKeyword
    const dispatch = throughSuper ? []
      : dispatchTargets(resolution.declarations, bundle, table, callee).filter((n) => !resolution.targets.includes(n))
    if (resolution.targets.length > 0 || dispatch.length > 0) {
      for (const to of resolution.targets) addEdge(from, to, "call", line)
      for (const to of dispatch) addEdge(from, to, "call", line, "dispatch")
      return
    }
    // a call through an import that was not found gives nothing and is counted nowhere
    if (throughMissingImport(callee)) return
    // `f.call(…)`, `f.apply(…)` call the project function f, `f.bind(…)` hands it on as a value
    if (ts.isCallExpression(site) && ts.isPropertyAccessExpression(callee) && FUNCTION_MEMBERS.has(callee.name.text)
      && resolution.declarations.every(outsideProject)) {
      const receiver = resolver.resolve(callee.expression).targets
      if (receiver.length > 0) {
        const kind = callee.name.text === "bind" ? "ref" : "call"
        for (const to of receiver) addEdge(from, to, kind, line)
        return
      }
    }
    if (isMethodCall) readReceiver(callee, resolution.declarations)
    const external = externalOf(callee)
    if (external) addExternal(from, external, line)
    else if ((ts.isCallExpression(site) || ts.isNewExpression(site)) && ts.isIdentifier(callee) && isExternalGlobal(callee)) {
      addExternal(from, { module: "<global>", name: callee.text }, line)
    }
    else {
      const method = isMethodCall ? externalMethod(callee, resolution.declarations) : undefined
      if (method) addExternal(from, method, line)
      if (isUnlinkedTarget(resolution.declarations, bundle, projectFiles)) {
        counters.unlinkedReferences++
        record(from.file, "unlinked", line)
      } else if (isMethodCall && resolution.declarations.length === 0 && !method?.knownReceiver) {
        onNameMatch(from, accessedName(callee) ?? "", line)
      }
    }
  }

  const onCall = (call: ts.CallExpression): void => {
    const callee = skipOuter(call.expression)
    const arg = call.arguments[0]
    const literalArg = arg !== undefined && ts.isStringLiteralLike(arg)
    if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequireCall(call)) {
      if (!literalArg) addDynamic(call)
      else if (isRequireCall(call) && isValueReference(call)) readData(call, resolver.resolve(call).declarations)
      return
    }
    if ((ts.isIdentifier(callee) && callee.text === "eval")
      || (ts.isElementAccessExpression(callee) && !isLiteralKey(skipOuter(callee.argumentExpression)))) {
      addDynamic(call)
      return
    }
    onCallSite(call, callee, ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
  }

  const onNew = (expr: ts.NewExpression): void => {
    const callee = skipOuter(expr.expression)
    if (ts.isIdentifier(callee) && callee.text === "Function") addDynamic(expr)
    else onCallSite(expr, callee, false)
  }

  const onReference = (n: ts.Identifier | ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.ShorthandPropertyAssignment): void => {
    const { targets, declarations } = resolver.resolve(n)
    if (targets.length) {
      for (const to of targets) addEdge(table.enclosing(n), to, "ref", lineOf(n))
      return
    }
    readData(n, declarations)
    if (!ts.isShorthandPropertyAssignment(n)) readReceiver(n, declarations)
  }

  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isImportEqualsDeclaration(n)
      || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return
    if (ts.isModuleDeclaration(n) && (ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Ambient)) return
    if (ts.isExpressionWithTypeArguments(n)) {
      // `class A extends B`: B is a value; `implements I` and `interface I extends J` are types
      const clause = n.parent
      if (ts.isHeritageClause(clause) && clause.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(clause.parent)) visit(n.expression)
      return
    }
    if (ts.isTypeNode(n)) return
    if (ts.isFunctionExpression(n) && table.callbacks.has(n)) {
      const top = outermost(n)
      const invoked = ts.isCallExpression(top.parent) && top.parent.expression === top
      addEdge(table.enclosing(top.parent), table.byDeclaration(n)!, invoked ? "call" : "ref", lineOf(n))
    } else if (ts.isCallExpression(n)) onCall(n)
    else if (ts.isNewExpression(n)) onNew(n)
    else if (ts.isTaggedTemplateExpression(n)) onCallSite(n, skipOuter(n.tag), ts.isPropertyAccessExpression(skipOuter(n.tag)))
    else if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      if (!isIntrinsicTag(n.tagName)) onCallSite(n, n.tagName as ts.Identifier | ts.ThisExpression | ts.PropertyAccessExpression, false)
    } else if (ts.isShorthandPropertyAssignment(n)) {
      if (!isExportList(n.parent) && !isAssignedPattern(n.parent)) onReference(n)
    } else if ((ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)
      || ts.isElementAccessExpression(n)) && isValueReference(n)) onReference(n)
    ts.forEachChild(n, visit)
  }

  // Add execution links first so a value read by the same loader does not double the link count.
  const live = imports.filter((link) => !link.typeOnly && link.from !== link.to)
  const loaders = new Set(live.map(link => bundle.sourceFile(link.from)))
  const loaded = new Set(live.map(link => bundle.sourceFile(link.to)))
  const seed = [...loaded].filter(sf => runsCodeOnLoad(sf, table)).map(sf => table.enclosing(sf).file)
  // a file that only imports runs the code of what it loads when it is loaded; a lazy load runs later, in its function
  const { runs } = filesThatRun(seed, live.filter((link) => !lazy.has(link)))
  for (const link of live) {
    if (!runs.has(link.to)) continue
    const to = table.moduleOf(link.to)
    const { declared, calls } = sites.get(link) ?? { declared: true, calls: [] }   // a link without sites counts as a declaration
    if (declared) addEdge(table.moduleOf(link.from), to, "import", link.line)
    for (const call of calls) addEdge(table.enclosing(call), to, "import", lineOf(call))
  }

  for (const file of files) ts.forEachChild(bundle.sourceFile(file.path), visit)

  for (const node of table.nodes) {
    node.dynamicCalls = dynamic.get(node) ?? 0
    node.externalCalls = [...(externals.get(node)?.values() ?? [])]
      .sort((a, b) => byCode(a.module, b.module) || byCode(a.name, b.name))
  }
  const list = [...edges.values()].map(({ edge, lines }) => ({ ...edge, lines: [...lines].sort((a, b) => a - b) }))
    .sort((a, b) => byCode(a.from, b.from) || byCode(a.to, b.to) || byCode(a.kind, b.kind) || byCode(a.certainty, b.certainty))
  const unresolved = [...dropped.values()].map(({ record, sites }) => ({
    ...record,
    sites: [...sites.values()].sort((a, b) => byCode(a.from, b.from) || a.line - b.line),
  })).sort((a, b) => byCode(a.name, b.name))
  return { edges: list, unresolved, counters, callSites: [...locations.values()] }
}
