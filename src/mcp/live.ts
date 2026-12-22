import { buildIndex, type GraphIndex } from "../core/graph/index.js"
import { indexProject } from "../core/indexer/indexProject.js"
import type { Graph } from "../core/model.js"
import { projectFingerprint } from "./fingerprint.js"
import { IdHistory } from "./history.js"

export interface Version {
  index: GraphIndex
  sources: ReadonlyMap<string, string>
  v: string
  unsettled?: true
  rebuilt?: true
}

export interface ProjectOptions {
  root: string
  ignore?: string[]
  log?: (message: string) => void
}

/** Synchronous publication. The first graph is also the explicit "session" comparison base. */
export class LiveIndex {
  readonly history = new IdHistory()
  private published?: Version
  private first?: { graph: Graph; startedAt: string }
  private fingerprint: () => string

  constructor(private options: ProjectOptions, private build = indexProject) {
    this.fingerprint = projectFingerprint(options.root, options.ignore)
  }

  get session() { return this.first }

  read(): Version {
    const { root, ignore, log } = this.options
    let before = this.fingerprint()
    const last = this.published
    if (last && !last.unsettled && before === last.v) return last
    for (let attempt = 1; ; attempt++) {
      log?.("Indexing the project…")
      // Retain at most 32 MiB of UTF-16 text in the current version. The session comparison keeps only the graph.
      let room = 32 * 1024 * 1024
      const sources = new Map<string, string>()
      const graph = this.build(root, { ignore, onSource(path, text) {
        const bytes = text.length * 2
        if (bytes > room) return
        room -= bytes
        sources.set(path, text)
      } })
      log?.(`Indexed ${graph.files.length} files in ${graph.stats.durationMs} ms.`)
      const after = this.fingerprint()
      if (before !== after && attempt === 1) {
        before = after
        continue
      }
      const index = buildIndex(graph)
      // A mixed read must never validate a cursor or a browser view of a later stable graph.
      const unsettled = before !== after
      const v = unsettled ? `unsettled-${graph.generatedAt}` : after
      if (last) this.history.update(last.index, index)
      this.first ??= { graph, startedAt: graph.generatedAt }
      return this.published = { index, sources, v, rebuilt: true, ...(unsettled && { unsettled: true }) }
    }
  }

  delivered(version: Version, reused: string[]) {
    if (version !== this.published) return
    delete version.rebuilt
    this.history.acknowledge(reused)
  }
}
