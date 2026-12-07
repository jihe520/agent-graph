/**
 * What happened to a session's branch through the graph, shown above its composer wherever its
 * conversation is open (DESIGN.md "应该": a git operation on the graph shows in the related agent's
 * conversation; once its worktree is merged or removed, the session's work is over and it says
 * why). dsh lets a plugin neither write into a session's log nor lock its composer, so this is a
 * note beside the input, not a message in the transcript or a read-only composer.
 */
import { useEffect, useState } from 'react'
import type { Operation } from '../shared/protocol.ts'
import type { Observable, SelectorHook, SessionListState, Translate } from './dsh.ts'
import { age } from './format.ts'
import type { GraphState } from './graph-store.ts'
import { notesFor } from './session-notes.ts'

const STORAGE_KEY = 'dsh-agent-graph.notes'
const MAX_LINES = 3
const KEEP_DISMISSED = 300

/** When the notes of each session were last dismissed, kept in localStorage. */
export interface DismissStore extends Observable<Readonly<Record<string, number>>> {
  dismiss(sessionId: string): void
}

export function createDismissStore(): DismissStore {
  let state: Record<string, number> = {}
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown
    if (typeof raw === 'object' && raw !== null) {
      state = Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
    }
  } catch {
    // Nothing dismissed yet.
  }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dismiss(sessionId) {
      const entries = Object.entries({ ...state, [sessionId]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, KEEP_DISMISSED)
      state = Object.fromEntries(entries)
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        // Dismissed for this page only.
      }
      for (const listener of [...listeners]) listener()
    },
  }
}

export interface NotesDockProps {
  sessionId: string
  useGraph: SelectorHook<GraphState>
  useSessionList: SelectorHook<SessionListState>
  useDismissed: SelectorHook<Readonly<Record<string, number>>>
  dismiss: (sessionId: string) => void
  t: Translate
}

/** Registered in `conversation.input.dock`: renders nothing unless the graph did something to this session's branch. */
export function NotesDock({ sessionId, useGraph, useSessionList, useDismissed, dismiss, t }: NotesDockProps) {
  const projects = useGraph(state => state.projects)
  const dir = useSessionList((state) => {
    const summary = state.byId[sessionId]
    return summary?.projectionValues?.workingDirectory ?? summary?.cwd ?? null
  })
  const dismissedAt = useDismissed(state => state[sessionId] ?? -1)
  const now = useNow(30_000)
  const { status, operations } = notesFor(sessionId, dir, projects)
  const shownStatus = status !== null && status.at > dismissedAt ? status : null
  const shown = operations.filter(op => op.at > dismissedAt).slice(0, MAX_LINES - (shownStatus === null ? 0 : 1))
  if (shownStatus === null && shown.length === 0) return null
  return (
    <div className="ag-note-dock">
      <style>{NOTES_CSS}</style>
      <div className="ag-note" role="status">
        <svg className="ag-note-glyph" viewBox="0 0 16 16" aria-hidden>
          <circle cx="4.5" cy="3.5" r="1.6" /><circle cx="4.5" cy="12.5" r="1.6" /><circle cx="11.5" cy="5.5" r="1.6" />
          <path d="M4.5 5.1v5.8M11.5 7.1c0 2.6-2.2 3.4-5.4 4.4" />
        </svg>
        <div className="ag-note-lines">
          {shownStatus !== null && (
            <p className="ag-note-status">
              <strong>{t(shownStatus.kind === 'merged' ? 'note.merged.title' : 'note.removed.title')}</strong>
              {shownStatus.kind === 'merged'
                ? t('note.merged', { branch: shownStatus.branch, trunk: shownStatus.trunk })
                : t(shownStatus.branch === null ? 'note.removed.gone' : 'note.removed', { worktree: baseName(shownStatus.worktree), branch: shownStatus.branch ?? '' })}
              {shownStatus.at > 0 && <span className="ag-note-time">{ago(t, shownStatus.at, now)}</span>}
            </p>
          )}
          {shown.map(op => (
            <p key={`${op.action}:${String(op.at)}`}>
              {operationText(t, op)}
              <span className="ag-note-time">{ago(t, op.at, now)}</span>
            </p>
          ))}
        </div>
        <button type="button" className="ag-note-close" aria-label={t('note.dismiss')} title={t('note.dismiss')} onClick={() => dismiss(sessionId)}>
          <svg viewBox="0 0 16 16" aria-hidden><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
        </button>
      </div>
    </div>
  )
}

export function operationText(t: Translate, op: Operation): string {
  const params = { branch: op.branch, trunk: op.trunk ?? 'main', detail: op.detail ?? '', worktree: op.worktree === null ? '' : baseName(op.worktree) }
  return t(`note.op.${op.action}`, params)
}

function ago(t: Translate, at: number, now: number): string {
  return now - at < 60_000 ? t('time.now') : t('note.ago', { age: age(t, at, now) })
}

function baseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

/** Outside the graph page: only dsh's `--dsw-alias-*` tokens, and the dock column the composer defines. */
const NOTES_CSS = `
.ag-note-dock {
  box-sizing: border-box;
  width: calc(100% - 2 * var(--dsh-composer-side-clearance, 0px) - 4 * var(--dsh-composer-dock-inset, 0px));
  margin: 0 auto;
}
.ag-note {
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  max-width: calc(var(--dsh-composer-card-max-width, 100%) - 4 * var(--dsh-composer-dock-inset, 0px));
  margin: 0 auto;
  padding: 7px 5px 7px 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.ag-note-glyph {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 3px;
  fill: none;
  stroke: var(--dsw-alias-label-tertiary);
  stroke-width: 1.3;
  stroke-linecap: round;
}
.ag-note-lines { flex: 1; min-width: 0; }
.ag-note-lines p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ag-note-lines p.ag-note-status { white-space: normal; }
.ag-note-lines strong { margin-right: 6px; color: var(--dsw-alias-label-primary); font-weight: 500; }
.ag-note-time { margin-left: 8px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.ag-note-close {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.ag-note-close:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
.ag-note-close svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; }
`
