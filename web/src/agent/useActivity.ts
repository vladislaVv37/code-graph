import { useCallback, useEffect, useRef, useState } from "react"
import type { ActivityEntry } from "../../../src/core/model.js"
import { fetchActivity } from "../api.js"

export function useActivity(graph: string, show: (entry: ActivityEntry, page?: number) => void) {
  const [open, setOpen] = useState(false)
  const [follow, setFollow] = useState(false)
  const [entries, setEntries] = useState<ActivityEntry[]>([])
  const [unread, setUnread] = useState(false)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState<{ graph: string; v: string }>()
  const cursor = useRef<string>(undefined)
  const firstPoll = useRef(true)
  const select = useCallback((entry: ActivityEntry, page?: number) => {
    setUnread(false)
    show(entry, page)
  }, [show])

  useEffect(() => {
    if (!open && !follow) return
    const controller = new AbortController()
    let timer: number
    async function poll() {
      try {
        const after = cursor.current
        const data = await fetchActivity(after, controller.signal)
        if (controller.signal.aborted) return
        setError(false)
        setVersion(old => old?.graph === data.generatedAt && old.v === data.v ? old : { graph: data.generatedAt, v: data.v })
        const latest = data.entries.at(-1)
        if (data.reset || latest) {
          cursor.current = latest?.id
          setEntries(old => {
            const start = data.firstId && !data.reset ? old.findIndex(entry => entry.id === data.firstId) : 0
            const kept = data.reset ? [] : old.slice(Math.max(0, start))
            return [...kept, ...data.entries]
          })
          if (latest && follow) select(latest)
          else setUnread(!!latest && !firstPoll.current)
        }
        firstPoll.current = false
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 2_000)
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [open, follow, graph, select])

  const toggleFollow = () => {
    const latest = entries.at(-1)
    if (!follow && latest) select(latest)
    setFollow(!follow)
  }
  const toggle = () => { setOpen(!open); if (!open) setUnread(false) }
  const dismiss = () => { setOpen(false); setFollow(false); setUnread(false) }
  const mismatch = (entry: ActivityEntry) => !!entry.v && (version?.graph !== graph || version.v !== entry.v)
  return { open, follow, entries, unread, error, loaded: !!version, mismatch, toggle, toggleFollow, dismiss, select }
}

export type Activity = ReturnType<typeof useActivity>
