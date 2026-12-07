/**
 * The git quick-action menu (DESIGN.md "git 操作"): opened by right-clicking a worktree row, an agent
 * row, or a commit row with a branch label. Every item is either available, showing the command it
 * will run, or greyed out with the one most fundamental reason. It is computed from the live view, so
 * it updates when conditions change; the Host checks again before running anything.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { commandLine, gitActions, type ActionFacts, type ActionKind, type ActionState, type Note } from '../shared/actions.ts'
import type { Translate } from './dsh.ts'
import { displayPath } from './format.ts'
import type { ProjectView, WorktreeView } from './model.ts'

export interface MenuTarget {
  key: string
  branch: string
  x: number
  y: number
}

/** Sessions at work in the branch's worktree and in the trunk's: the facts only the browser has. */
export function factsFor(view: ProjectView, branch: string): ActionFacts {
  const busy = (wt: WorktreeView | undefined): number => wt?.agents.filter(a => a.state === 'running' || a.state === 'waiting').length ?? 0
  return {
    writing: busy(view.worktrees.find(wt => wt.branch?.name === branch)),
    trunkWriting: busy(view.worktrees.find(wt => wt.branch?.name === view.trunk)),
  }
}

/** Sessions working on a branch, whose conversations an action on it concerns: its worktree's agents and their subagents. */
export function sessionsOn(view: ProjectView, branch: string): string[] {
  return view.worktrees.find(wt => wt.branch?.name === branch)?.agents.flatMap(agent => [agent.id, ...agent.subagents.map(sub => sub.id)]) ?? []
}

export function actionsFor(view: ProjectView, branch: string, message?: string): ActionState[] {
  if (view.repo === null) return []
  return gitActions({ repo: view.repo, branch, facts: factsFor(view, branch), ...(message === undefined ? {} : { message }) })
}

export function noteText(t: Translate, note: Note | undefined): string {
  return note === undefined ? '' : t(`git.${note.key}`, note.params)
}

export function actionLabel(t: Translate, kind: ActionKind, trunk: string | null): string {
  return t(`git.${kind}`, { trunk: trunk ?? 'main' })
}

/** A default commit message: the task of the first session working in the worktree. */
export function defaultMessage(view: ProjectView, branch: string): string {
  return view.worktrees.find(wt => wt.branch?.name === branch)?.agents[0]?.title ?? ''
}

interface Props {
  t: Translate
  view: ProjectView
  target: MenuTarget
  onRun: (kind: ActionKind, message?: string) => Promise<{ refused?: Note } | void>
  onClose: () => void
}

export function GitMenu({ t, view, target, onRun, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: target.x, top: target.y })
  const [writing, setWriting] = useState(false)
  const [message, setMessage] = useState(() => defaultMessage(view, target.branch))
  const [armed, setArmed] = useState<ActionKind | null>(null)
  const [running, setRunning] = useState<ActionKind | null>(null)
  const [refused, setRefused] = useState<{ kind: ActionKind; reason: Note } | null>(null)
  const states = useMemo(() => actionsFor(view, target.branch, message), [view, target.branch, message])
  const wt = view.worktrees.find(w => w.branch?.name === target.branch)

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (box === undefined) return
    setPosition({
      left: Math.max(8, Math.min(target.x, window.innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(target.y, window.innerHeight - box.height - 8)),
    })
  }, [target.x, target.y, writing])

  // Focus the first item once; close on Escape (first in the page's chain) and on clicks outside.
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close.current()
    }
    const onPointer = (event: PointerEvent): void => {
      if (!ref.current?.contains(event.target as Node)) close.current()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
    }
  }, [])

  // A destructive item disarms itself if the second click does not come.
  useEffect(() => {
    if (armed === null) return undefined
    const timer = setTimeout(() => setArmed(null), 4_000)
    return () => clearTimeout(timer)
  }, [armed])

  const run = (state: ActionState, text?: string): void => {
    setRunning(state.kind)
    setRefused(null)
    onRun(state.kind, text).then((outcome) => {
      if (outcome?.refused !== undefined) {
        setRefused({ kind: state.kind, reason: outcome.refused })
        setRunning(null)
      }
    }, () => setRunning(null))
  }

  const choose = (state: ActionState): void => {
    if (!state.available || running !== null) return
    if (state.kind === 'commit' && !writing) {
      setWriting(true)
      return
    }
    if (state.confirm && armed !== state.kind) {
      setArmed(state.kind)
      return
    }
    run(state, state.kind === 'commit' ? message : undefined)
  }

  // Up and down move between items.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button.ag-menu-action:not(:disabled)') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
  }

  return (
    <div
      ref={ref} className="ag-git-menu" role="menu" aria-label={target.branch} style={position}
      onKeyDown={onKeyDown} onContextMenu={(event) => { event.preventDefault() }}
    >
      <div className="ag-git-menu-head">
        <span className="ag-mono">{target.branch}</span>
        {wt !== undefined && <span className="ag-muted">{t('git.in', { worktree: wt.primary ? t('wt.primary') : wt.name })}</span>}
      </div>
      {states.length === 0 && <p className="ag-git-empty">{t('git.none')}</p>}
      {states.map((state) => {
        const reason = refused?.kind === state.kind ? refused.reason : state.reason
        const disabled = !state.available || refused?.kind === state.kind || (running !== null && running !== state.kind)
        const commands = state.steps.map(step => commandLine(step, displayPath)).join(' && ')
        const isArmed = armed === state.kind
        return (
          <div key={state.kind} className={`ag-git-item${state.available ? '' : ' is-off'}${isArmed ? ' is-armed' : ''}`}>
            <button
              type="button" role="menuitem" className="ag-menu-action" disabled={disabled}
              aria-describedby={`ag-git-${state.kind}-detail`} onClick={() => choose(state)}
            >
              <span className="ag-git-label">
                {running === state.kind ? t('git.running') : isArmed ? t('git.confirm', { action: actionLabel(t, state.kind, view.trunk) }) : actionLabel(t, state.kind, view.trunk)}
              </span>
              <span className="ag-git-hint">{reason !== undefined ? noteText(t, reason) : noteText(t, state.hint)}</span>
            </button>
            <div className="ag-git-detail" id={`ag-git-${state.kind}-detail`}>
              {state.available && refused?.kind !== state.kind && <code>{commands}</code>}
            </div>
            {state.kind === 'commit' && writing && state.available && (
              <form className="ag-git-commit" onSubmit={(event) => { event.preventDefault(); run(state, message) }}>
                <input
                  autoFocus value={message} placeholder={t('git.message')} aria-label={t('git.message')}
                  onChange={event => setMessage(event.target.value)}
                />
                <button type="submit" className="ag-btn is-primary" disabled={running !== null}>{actionLabel(t, 'commit', view.trunk)}</button>
              </form>
            )}
          </div>
        )
      })}
    </div>
  )
}
