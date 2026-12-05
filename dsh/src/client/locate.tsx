/**
 * "Show this commit in the graph" from any conversation (DESIGN.md: commits in a conversation can be
 * located on the graph). dsh renders the transcript itself, so the hook is its text-interaction
 * seat: select a commit id, right-click the selection, choose the action. (Plain selection already
 * belongs to dsh's Quote action, which takes every selection; the context menu gesture is free.)
 */
import { useEffect } from 'react'
import type { ResolveResponse } from '../shared/protocol.ts'
import type { Observable, Translate } from './dsh.ts'

export const LOCATE_ID = 'agent-graph.locate'

const SHA = /^[0-9a-f]{7,40}$/i

/** The commit id in a piece of selected text, if that is all it is. */
export function commitIdIn(text: string | null): string | null {
  const trimmed = text?.trim().replace(/^`|`$/g, '') ?? ''
  return SHA.test(trimmed) ? trimmed.toLowerCase() : null
}

export interface LocateRequest {
  readonly sha: string
  /** Rounds of older history loaded while looking for it. */
  readonly rounds: number
  /**
   * What the Host found for this id: the commit object and the commit it became when history was
   * rewritten. Null when the Host could not answer; absent until asked.
   */
  readonly origin?: ResolveResponse | null
}

export interface LocateStore extends Observable<LocateRequest | null> {
  request(sha: string): void
  retry(): void
  /** The Host's answer for the id being looked for. */
  resolved(sha: string, origin: ResolveResponse | null): void
  clear(): void
}

export function createLocateStore(): LocateStore {
  let state: LocateRequest | null = null
  const listeners = new Set<() => void>()
  const set = (next: LocateRequest | null): void => {
    state = next
    for (const listener of [...listeners]) listener()
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    request: sha => set({ sha, rounds: 0 }),
    retry: () => { if (state !== null) set({ ...state, rounds: state.rounds + 1 }) },
    resolved: (sha, origin) => { if (state?.sha === sha) set({ ...state, origin }) },
    clear: () => set(null),
  }
}

interface LocateActionProps {
  dismiss: () => void
  readText: () => string | null
  clearSelection: () => void
  t: Translate
  onLocate: (sha: string) => void
}

/** The floating action in dsh's chat text-interaction seat. */
export function LocateAction({ dismiss, readText, clearSelection, t, onLocate }: LocateActionProps) {
  const sha = commitIdIn(readText())
  useEffect(() => {
    if (sha === null) dismiss()
  }, [sha, dismiss])
  if (sha === null) return null
  return (
    <>
      <style>{LOCATE_CSS}</style>
      <button
        type="button"
        className="ag-locate"
        onPointerDown={(event) => { event.preventDefault() }}
        onClick={() => {
          onLocate(sha)
          clearSelection()
          dismiss()
        }}
      >
        {t('locate.action', { sha: sha.slice(0, 7) })}
      </button>
    </>
  )
}

const LOCATE_CSS = `
.ag-locate {
  padding: 5px 10px;
  border: none;
  border-radius: 999px;
  /* Opaque: the transcript under the selection must not show through. */
  background: var(--dsw-alias-hovercard-bg, var(--dsw-alias-bg-layer-2));
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
  cursor: pointer;
}
.ag-locate:hover, .ag-locate:focus-visible { background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, var(--dsw-alias-hovercard-bg, var(--dsw-alias-bg-layer-2))); }
`
