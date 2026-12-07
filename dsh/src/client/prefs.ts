/** View preferences, kept in localStorage. */
import type { Observable } from './dsh.ts'

const STORAGE_KEY = 'dsh-agent-graph.prefs'

export interface Prefs {
  /** Color lanes and commits by the model working on them, or one color per branch. */
  color: 'agent' | 'branch'
  showWorktrees: boolean
  showSubagents: boolean
  showLegend: boolean
  /** Select the graph when the app starts. */
  openAtStart: boolean
  /** Selected project key, or 'all' for side-by-side columns. */
  project: string
  /** Model families dimmed by the filter. */
  dimmed: readonly string[]
}

const DEFAULTS: Prefs = { color: 'agent', showWorktrees: true, showSubagents: true, showLegend: false, openAtStart: true, project: 'all', dimmed: [] }

export interface PrefsStore extends Observable<Prefs> {
  set(patch: Partial<Prefs>): void
}

export function createPrefsStore(): PrefsStore {
  let state = load()
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(patch) {
      state = { ...state, ...patch }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        // The preference lasts for this page only.
      }
      for (const listener of [...listeners]) listener()
    },
  }
}

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Prefs>
    return {
      color: raw.color === 'branch' ? 'branch' : 'agent',
      showWorktrees: raw.showWorktrees !== false,
      showSubagents: raw.showSubagents !== false,
      showLegend: raw.showLegend === true,
      openAtStart: raw.openAtStart !== false,
      project: typeof raw.project === 'string' ? raw.project : 'all',
      dimmed: Array.isArray(raw.dimmed) ? raw.dimmed.filter((id): id is string => typeof id === 'string') : [],
    }
  } catch {
    return DEFAULTS
  }
}
