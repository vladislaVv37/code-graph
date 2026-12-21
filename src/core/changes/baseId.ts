import type { BaseInfo } from "../model.js"

export type BaseRef = { kind: "git"; commit: string } | { kind: "snapshot"; id: string } | { kind: "session" } | { kind: "file"; path: string }

export function baseId(info: BaseInfo): string {
  switch (info.kind) {
    case "git": return "git:" + info.commit
    case "snapshot": return "snapshot:" + info.id
    case "session": return "session"
    case "file": return "file:" + info.path
  }
}

export function parseBaseId(id: string): BaseRef | null {
  if (id === "session") return { kind: "session" }
  if (/^git:(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) return { kind: "git", commit: id.slice(4) }
  if (/^snapshot:\d{13}-[A-Za-z0-9._-]{1,40}$/.test(id)) return { kind: "snapshot", id: id.slice(9) }
  if (id.startsWith("file:") && id.length > 5) return { kind: "file", path: id.slice(5) }
  return null
}
