import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { ActivityEntry } from "../../../src/core/model.js"

export function argumentOf({ args }: ActivityEntry): string {
  if (args.from && args.to) return `${args.from} → ${args.to}`
  const arg = args.target ?? args.id ?? args.query ?? args.queries ?? args.reads
    ?? args.file ?? args.path ?? args.from ?? args.base ?? args.mode ?? ""
  return Array.isArray(arg) ? arg.join(", ") : String(arg)
}

export const size = (bytes: number) => bytes < 1000 ? `${bytes} B`
  : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

/** Only this page's recorded ids belong to the slice. Targets are marks, never extra vertices. */
export function agentSlice(index: GraphIndex, entry: ActivityEntry, page: number, budget: number, hideTests: boolean) {
  const targets = new Set(entry.targets)
  const visible: string[] = []
  let missing = 0, hidden = 0
  for (const id of new Set(entry.ids)) {
    const node = index.nodeById.get(id)
    if (!node) missing++
    else if (hideTests && index.fileByPath.get(node.file)?.isTest) hidden++
    else visible.push(id)
  }
  visible.sort((a, b) => Number(targets.has(b)) - Number(targets.has(a)))
  const pages = Math.max(1, Math.ceil(visible.length / budget))
  const current = Math.max(0, Math.min(pages - 1, page))
  return {
    entry, targets, missing, hidden, omitted: Math.max(0, entry.idsTotal - entry.ids.length),
    page: current, pages, ids: visible.slice(current * budget, (current + 1) * budget),
  }
}

export type AgentSlice = ReturnType<typeof agentSlice>
