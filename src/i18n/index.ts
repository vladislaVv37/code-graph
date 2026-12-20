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
  stat: Record<"files" | "nodes" | "sureEdges" | "unsureEdges" | "entryPoints" | "dynamicCalls" | "unresolvedMemberCalls"
    | "unresolvedImports" | "unlinkedReferences" | "skippedFiles" | "time", string>
  ui: {
    search: string; overview: string; beamOf(name: string): string; refresh: string; showBeam: string; sureOnly: string
    beamTooBig(selected: number, limit: number): string       // why "Show full beam" is not available for a selection
    hideTests: string; collapseAll: string; openInEditor: string; stale: string; health: string
    moreAbove(n: number): string; moreBelow(n: number): string; moreFunctions(n: number): string
    affectedInFile(n: number): string; dynamicCalls(n: number): string; nodesOnCanvas(n: number): string
    appTitle: string; loading: string; loadFailed: string; layoutFailed: string; hint: string
    layoutPending: string                        // over the picture while the layout of a new view takes long
    functionCount(n: number): string; fileCount(n: number): string; entryPointCount(n: number): string; testFile: string
    entryKind: Record<"route" | "script" | "export" | "custom", string>
    kinds: Record<"function" | "method" | "class" | "module" | "file", string>   // the word for what a node or a file is
    keyPlan: string
    searchResults: string
    codeOf(name: string): string                 // the accessible name of the code panel
    closePanel: string
    loadingCode: string
    codeFailed(detail: string): string           // the request for the code of a node failed
    refreshFailed(detail: string): string        // a new indexing failed; the old graph stays
    healthSummary(warnings: number): string      // the accessible name of the index health badge
    unsureOnly: string                           // the title of the mark of a neighbour linked only through unsure links
    callCount(n: number): string                 // how many times an external function is called
  }
}

export const messages: Messages = en
