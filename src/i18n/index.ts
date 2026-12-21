import type { Mismatch } from "../core/changes/mismatch.js"
import type { EdgeKind, EffectKind, FileChange, Finding, NodeChange, Trail } from "../core/model.js"
import { en } from "./en.js"

export interface Messages {
  affected(entryPoints: number, functions: number, unsureFunctions: number): string
  tests(count: number): string
  uses(count: number): string
  notCounted(count: number): string
  entryPointsTitle: string
  callersTitle: string
  calleesTitle: string
  externalCallsTitle: string
  notFound(query: string): string
  ambiguous(query: string): string
  noSourceFiles(dir: string): string
  dirNotFound(dir: string): string
  cannotWrite(file: string): string
  moreCallers(n: number): string        // the rest of a long caller list
  serveRunning(url: string): string
  serverFailed(port: number, reason: string): string   // the port asked for; the reason is the system's message
  webNotBuilt: string
  badPort(value: string): string
  usage: string
  badArguments(detail: string): string
  missingQuery: string
  unknownCommand(command: string, commands: string[]): string
  suggestions(names: string[]): string
  misplaced(flag: string, command: string): string
  agent: {
    title: string; calls: string; follow: string; followHint: string; unread: string
    empty: string; setup: string; privacy: string; copy: string; copied: string; manual: string
    error: string; failed: string; another: string; mismatch: string; none: string; returned: string
    nodes(n: number): string; files(n: number): string; sources(size: string): string
    missing(n: number): string; hidden(n: number): string; omitted(n: number): string
    previous: string; next: string; page(current: number, pages: number): string
  }
  trail: {
    note: string; title: string; radius: string; results: string; steps: string; showPath: string; path: string
    from(name: string): string; pathTo(name: string): string; summary(counts: Trail["counts"]): string
    hidden(n: number): string; more(n: number): string; back: string; previous: string
    empty: string; truncated: string; cut: string; all: string; noPath: string; pathLimit: string
    surePath: string; unsurePath: string; repeat(n: number): string; also: string; via: Record<EdgeKind, string>
    badDepth: string; missingQuery: string; single: string; mode: string; fromEntry: string
    lost: string; diagram: string; step(n: number): string; total(n: number): string; line(n: number): string
    collapse(n: number): string; chain: string; unsure: string; withoutEffects(n: number): string
    kind: Record<EffectKind, string>; access: Record<"read" | "write", string>
  }
  progress: Record<"scan" | "program" | "nodes" | "entrypoints" | "edges", string>
  diagnostics: {
    syntax: string
    syntaxAt(file: string, line: number, column: number, code: number, detail: string): string
    ignore(mask: string): string
    profile(path: string): string
    folders(total: number, largest: string[]): string
    skipped(path: string, reason: string): string
    incomplete(detail: string, earlier: boolean): string
    more(n: number): string
    read: string
    readers: string
    dataSources: string
    importSites: string
    typeOnly: string
  }
  server: {
    noEarlierCode: string
    badBase: string
    badSnapshot: string
    notFound: string
    forbidden: string
    wrongMethod: string
    missingId: string
    unknownNode(id: string): string
  }
  layers: {
    list: string
    missingName(position: number): string
    duplicate(name: string): string
    strings(name: string, field: string): string
    empty(name: string): string
    unknown(name: string, other: string): string
  }
  changes: {
    affected(entryPoints: number, functions: number, tests: number): string
    nothingToCompare(inGit: boolean, hasWarning: boolean): string
    noCommit: string
    noLayerRules: string
    layerCount(n: number): string
    warning(text: string): string
    was(place: string): string
    wasLine(line: number): string
    snapshotNotUsed(reason: string): string
    since(what: string): string
    uncommitted: string
    lastCommit: string
    theBranch(label: string): string
    snapshot(name: string): string
    snapshotPick(name: string): string
    saved(time: string): string
    session: string
    sessionPick: string
    graphFile(path: string): string
    module(file: string): string
    finding: Record<Exclude<Finding["kind"], "no-callers">, string>
    noCallers: Record<Extract<Finding, { kind: "no-callers" }>["reason"], string>
    imports(from: string, to: string): string
    importsPackage(from: string, name: string): string
    calls(from: string, to: string): string
    status: Record<NodeChange["status"], string>
    fileStatus: Record<FileChange["status"], string>
    noChange: string
    files(detail: string): string
    entries: string
    findings(n: number, hasBase: boolean): string
    newImport(where: string): string
    possiblyUnused(n: number): string
    listAll: string
    more(n: number): string
    already: string
    oldCount(kind: Finding["kind"], n: number): string
    saveHint: string
    savedSnapshot(name: string): string
    keptIn(folder: string): string
    noneKept(folder: string): string
    deletedSnapshot(name: string): string
    noSnapshot(name: string): string
    deletedCount(n: number): string
    badName: string
    taken(name: string): string
    unreadable(name: string): string
    branchPoint(name: string): string
    baseNotFound(base: string): string
    notComparable(what: Mismatch["what"], earlier: string, current: string): string
    warnSettings(files: string): string
    warnOutside(files: string): string
    warnMissing(files: string): string
  }
  stat: Record<"files" | "nodes" | "sureEdges" | "unsureEdges" | "entryPoints" | "dynamicCalls" | "unresolvedMemberCalls"
    | "unresolvedImports" | "unlinkedReferences" | "skippedFiles" | "time", string>
  ui: {
    compare: string; comparing: string; compareAgain: string; compareWith: string; defaultBase: string
    changesCount(n: number): string; findingsCount(n: number): string
    changeSummary(since: string, counts: Record<NodeChange["status"], number>, findings: number): string
    currentFindings(n: number): string
    saveSnapshot: string; snapshotSaved(name: string): string; snapshotFailed(detail: string): string
    compareFailed(detail: string): string; basesFailed(detail: string): string
    graphChanged: string
    changes: string; moreChanges(n: number): string; noChangesSince(base: string): string; changesHidden: string
    changeSign: { added: "+"; changed: "~"; rewired: "~"; moved: "→"; removed: "−"; alert: "!"; noCallers: "∅" }
    markTitle(added: number, changed: number, alert: boolean): string
    possiblyUnused: string; moreChangesButton: string; cycleLink: string; addedLink: string
    sectionTitle(title: string, n: number): string
    tabCode: string; tabChanges: string; callsAdded: string; callsRemoved: string; calledBy: string
    movedFrom(where: string): string
    noLines: { snapshot: string; session: string; file: string; tooLong: string; failed(error: string): string }
    pickCommit: string; signatureWas: string; signatureNow: string; docWas: string; docNow: string; noDoc: string
    linesWere(a: number, b: number, c: number, d: number): string
    bodyOnly: string; removedNoCode: string; removedFrom(file: string, a: number, b: number): string
    search: string; overview: string; beamOf(name: string): string; refresh: string; showBeam: string; sureOnly: string
    beamTooBig(selected: number, limit: number): string       // why "Show full beam" is not available for a selection
    hideTests: string; collapseAll: string; openInEditor: string; stale: string; health: string
    moreAbove(n: number): string; moreBelow(n: number): string; moreFunctions(n: number): string
    moreButtons: string                          // the accessible name of the "more" buttons in the corner of a beam
    affectedInFile(n: number): string; dynamicCalls(n: number): string; nodesOnCanvas(n: number): string
    appTitle: string; loading: string; loadFailed: string; layoutFailed: string; hint: string
    layoutPending: string                        // over the picture while the layout of a new view takes long
    functionCount(n: number): string; fileCount(n: number): string; entryPointCount(n: number): string; testFile: string
    entryKind: Record<"route" | "script" | "export" | "custom", string>
    kinds: Record<"function" | "method" | "class" | "module" | "file", string>   // the word for what a node or a file is
    keyPlan: string
    searchResults: string
    searchCount(count: number): string
    nextItems(n: number): string
    scanWarnings: string
    compactBeam: string
    compactHint: string
    currentBeam: string
    codeOf(name: string): string                 // the accessible name of the code panel
    closePanel: string
    loadingCode: string
    codeFailed(detail: string): string           // the request for the code of a node failed
    refreshFailed(detail: string): string        // a new indexing failed; the old graph stays
    selectionLost: string                        // a refresh dropped a picked function it could not tell from a same-named one
    healthSummary(warnings: number): string      // the accessible name of the index health badge
    unsureOnly: string                           // the title of the mark of a neighbour linked only through unsure links
    callCount(n: number): string                 // how many times an external function is called
  }
}

export const messages: Messages = en
