// What the page asks its own server (src/server/server.ts).
import type { Graph, NodeSource } from "../../src/core/model.js"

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

export function fetchSource(nodeId: string): Promise<NodeSource> {
  return request<NodeSource>(`/api/source?id=${encodeURIComponent(nodeId)}`)
}

export function reindex(): Promise<Graph> {
  return request<Graph>("/api/reindex", { method: "POST" })
}
