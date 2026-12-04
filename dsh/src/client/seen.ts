/**
 * When you last looked at each session, kept in localStorage so "done" survives a reload.
 * dsh's own completion reminder lives in page memory only and is lost on reload.
 *
 * A session counts as seen when its conversation is open in the main view (retained by
 * `mainView` while no global page covers it) or in the graph's side pane. Turns that ended
 * before the plugin first ran count as seen, so installing it does not mark all history done.
 */
import type { ClientContext, Observable } from './dsh.ts'

const STORAGE_KEY = 'dsh-agent-graph.seen'

export interface SeenState {
  /** When the plugin first ran in this browser. */
  readonly since: number
  readonly seen: Readonly<Record<string, number>>
}

export interface SeenStore extends Observable<SeenState> {
  mark(sessionId: string, at?: number): void
}

export function createSeenStore(ctx: ClientContext): SeenStore {
  let state = load()
  const listeners = new Set<() => void>()
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  const save = (): void => {
    saveTimer = null
    const live = ctx.sessions.list.getSnapshot()
    // Forget sessions that no longer exist, once the list is known.
    const seen = live.phase === 'ready'
      ? Object.fromEntries(Object.entries(state.seen).filter(([id]) => id in live.byId))
      : state.seen
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ since: state.since, seen }))
    } catch {
      // Private mode or a full quota: "done" falls back to page memory, like dsh's own reminder.
    }
  }

  const mark = (sessionId: string, at = Date.now()): void => {
    if ((state.seen[sessionId] ?? 0) >= at) return
    state = { ...state, seen: { ...state.seen, [sessionId]: at } }
    for (const listener of [...listeners]) listener()
    saveTimer ??= setTimeout(save, 1_000)
  }

  // Whatever the main view shows is being looked at.
  const watchMainView = (): void => {
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null) return
    for (const summary of Object.values(ctx.sessions.list.getSnapshot().byId)) {
      if ((summary.retainedBy?.mainView ?? 0) === 0) continue
      const ended = summary.projectionValues?.agentGraphActivity?.end?.at ?? 0
      if (ended > (state.seen[summary.id] ?? 0)) mark(summary.id, Date.now())
    }
  }
  ctx.effect(() => ctx.sessions.list.subscribe(watchMainView), 'agent-graph: main view sessions')
  ctx.effect(() => ctx.layout.panelInfo.subscribe(watchMainView), 'agent-graph: main view panel')
  ctx.effect(() => () => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      save()
    }
  }, 'agent-graph: seen persistence')

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    mark,
  }
}

function load(): SeenState {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<SeenState> | null
    if (raw !== null && typeof raw.since === 'number' && typeof raw.seen === 'object' && raw.seen !== null) {
      return { since: raw.since, seen: raw.seen }
    }
  } catch {
    // Start over below.
  }
  const fresh = { since: Date.now(), seen: {} }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh))
  } catch {
    // See save().
  }
  return fresh
}
