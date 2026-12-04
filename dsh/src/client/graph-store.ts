/**
 * The repositories' graphs, kept current by long-polling the Host while some component is
 * subscribed (that is, while the page is open). Polling stops when the page closes.
 */
import { API_ROOT, type ActRequest, type ActResponse, type ProjectGraph, type SnapshotResponse, type WatchResponse } from '../shared/protocol.ts'
import type { Observable } from './dsh.ts'

export interface GraphState {
  phase: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  projects: readonly ProjectGraph[]
}

export interface GraphStore extends Observable<GraphState> {
  /** Load older history of one project. */
  more(key: string): Promise<void>
  /** Run a git quick action; the graph catches up through the watch. */
  act(request: ActRequest): Promise<ActResponse>
}

export function createGraphStore(): GraphStore {
  let state: GraphState = { phase: 'idle', error: null, projects: [] }
  const listeners = new Set<() => void>()
  let running: AbortController | null = null

  const set = (next: GraphState): void => {
    state = next
    for (const listener of [...listeners]) listener()
  }

  /** POST to one of the Host half's routes; document-relative, so it works under any mount the page is served at. */
  async function call<T>(endpoint: string, payload: unknown, signal?: AbortSignal): Promise<T> {
    const url = new URL(`${API_ROOT.slice(1)}/${endpoint}`, document.baseURI)
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'same-origin',
      ...(signal === undefined ? {} : { signal }),
    })
    const body = await response.json().catch(() => null) as { message?: unknown } | null
    if (!response.ok) {
      throw new Error(typeof body?.message === 'string' ? body.message : `HTTP ${String(response.status)}`)
    }
    return body as T
  }

  async function poll(signal: AbortSignal): Promise<void> {
    let failures = 0
    if (state.phase !== 'ready') set({ ...state, phase: 'loading', error: null })
    while (!signal.aborted) {
      try {
        if (state.phase !== 'ready') {
          const { projects } = await call<SnapshotResponse>('snapshot', {}, signal)
          set({ phase: 'ready', error: null, projects })
        } else {
          const revs = Object.fromEntries(state.projects.map(project => [project.key, project.rev]))
          const { changed, keys } = await call<WatchResponse>('watch', { revs }, signal)
          const sameKeys = keys.length === state.projects.length && keys.every((key, i) => state.projects[i]?.key === key)
          if (changed.length > 0 || !sameKeys) {
            const byKey = new Map(state.projects.map(project => [project.key, project]))
            for (const project of changed) byKey.set(project.key, project)
            set({ phase: 'ready', error: null, projects: keys.flatMap(key => byKey.get(key) ?? []) })
          } else if (state.error !== null) {
            set({ ...state, error: null })
          }
        }
        failures = 0
      } catch (error) {
        if (signal.aborted) return
        failures++
        // A single dropped long poll is routine (a sleeping laptop, a frozen tab); say something only if it keeps failing.
        if (failures >= 2 || state.phase !== 'ready') {
          set({ ...state, phase: state.phase === 'ready' ? 'ready' : 'error', error: error instanceof Error ? error.message : String(error) })
        }
        await sleep(failures === 1 ? 500 : Math.min(15_000, 1_000 * 2 ** Math.min(failures, 4)), signal)
      }
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      if (running === null) {
        const controller = new AbortController()
        running = controller
        void poll(controller.signal)
      }
      return () => {
        listeners.delete(listener)
        // Let a remount in the same tick keep the poll alive.
        queueMicrotask(() => {
          if (listeners.size > 0 || running === null) return
          running.abort()
          running = null
        })
      }
    },
    act: request => call<ActResponse>('act', request),
    async more(key) {
      const { project } = await call<{ project: ProjectGraph | null }>('more', { key })
      if (project === null) return
      set({ ...state, projects: state.projects.map(existing => existing.key === key ? project : existing) })
    },
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}
