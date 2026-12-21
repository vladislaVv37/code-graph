// What the page asks its own server (src/server/server.ts).
import type { ActivityPage, BasesAnswer, ChangeReport, Graph, NodeSource } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"

/** A response that is not 2xx becomes an Error with the server's `error` text. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  if (!response.ok) {
    let text = `${response.status} ${response.statusText}`.trim()
    try {
      const body: unknown = await response.json()
      if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") text = (body as { error: string }).error
    } catch {
      // not JSON: keep the status line
    }
    throw new Error(text)
  }
  return (await response.json()) as T
}

export function fetchGraph(): Promise<Graph> {
  return request<Graph>("/api/graph")
}

export function fetchActivity(after: string | undefined, signal: AbortSignal): Promise<ActivityPage> {
  return request(after ? "/api/activity?after=" + encodeURIComponent(after) : "/api/activity", { priority: "low", signal })
}

export function fetchSource(nodeId: string): Promise<NodeSource> {
  return request<NodeSource>(`/api/source?id=${encodeURIComponent(nodeId)}`)
}

export function reindex(): Promise<Graph> {
  return request<Graph>("/api/reindex", { method: "POST" })
}

export function fetchBases(): Promise<BasesAnswer> {
  return request("/api/bases", { priority: "low" })
}

export function fetchChanges(base?: string): Promise<ChangeReport> {
  return request(base === undefined ? "/api/changes" : "/api/changes?base=" + encodeURIComponent(base))
}

/** Another tab can refresh the shared server. Catch up once, without asking it to index the project again. */
export async function fetchComparison(graph: string, base?: string): Promise<{ report: ChangeReport; updated?: Graph }> {
  const report = await fetchChanges(base)
  if (report.graph === graph) return { report }
  const updated = await fetchGraph()
  if (updated.generatedAt !== report.graph) throw new Error(m.ui.graphChanged)
  return { report, updated }
}

export function fetchEarlierSource(nodeId: string, base: string): Promise<NodeSource> {
  return request(`/api/source?id=${encodeURIComponent(nodeId)}&base=${encodeURIComponent(base)}`)
}

export function saveSnapshot(name?: string): Promise<{ id: string; name: string; savedAt: string }> {
  return request("/api/snapshots", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
  })
}
