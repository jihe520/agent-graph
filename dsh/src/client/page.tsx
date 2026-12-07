/** The Agent graph page, registered in the `main` slot. */
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import css from './styles.css'
import type { PendingApproval, RootStandardProps, SelectorHook, Translate } from './dsh.ts'
import { elapsed, age, displayPath } from './format.ts'
import type { GraphState } from './graph-store.ts'
import { commandLine, type ActionKind, type Note } from '../shared/actions.ts'
import type { ActRequest, ActResponse, CommitInfo, ProjectGraph } from '../shared/protocol.ts'
import { buildProject, type AgentState, type AgentView, type ProjectView, type WorktreeView } from './model.ts'
import { seriesColor, VendorAvatar } from './marks.tsx'
import { commitIdIn, type LocateRequest } from './locate.tsx'
import { Legend } from './legend.tsx'
import { actionLabel, factsFor, GitMenu, sessionsOn, type MenuTarget } from './menu.tsx'
import { CONVERSATION_SLOT } from './pane.tsx'
import { Toast, type ToastState } from './toast.tsx'
import type { Prefs } from './prefs.ts'
import { ProjectColumn, type ProjectActions } from './project.tsx'
import type { SeenState } from './seen.ts'
import type { Vendor } from './vendor.ts'

/** A retained dsh session; released when the pane closes. Opaque here, it goes straight to SessionProvider. */
export interface SessionHold {
  release(): void
}

export interface PageActions {
  setPrefs(patch: Partial<Prefs>): void
  /** Show a session's conversation in dsh's main view (leaves the graph). */
  openInMain(sessionId: string): void
  /** Hold a session for the pane's conversation. */
  retain(sessionId: string): SessionHold
  more(key: string): Promise<void>
  markSeen(sessionId: string): void
  /** Look again for the requested commit after loading older history. */
  locateRetry(): void
  locateClear(): void
  /** Ask for a commit by (a prefix of) its id. */
  locate(sha: string): void
  /** Ask the Host where the requested commit object is (it answers through the locate state). */
  locateResolve(sha: string): void
  /** A localized approval reason. */
  reasonText(pending: PendingApproval): string
  /** Read the activity of shown sessions that do not have it yet. */
  hydrate(sessionIds: readonly string[]): void
  /** Run a git quick action on the Host. */
  act(request: ActRequest): Promise<ActResponse>
}

export interface PageInjected {
  useGraph: SelectorHook<GraphState>
  useSeen: SelectorHook<SeenState>
  usePrefs: SelectorHook<Prefs>
  useLocate: SelectorHook<LocateRequest | null>
  actions: PageActions
}

/** What the page receives for the session-scoped child slot it declares. */
interface ChildSlots {
  SessionProvider: ComponentType<{ session?: unknown; children?: ReactNode }>
  renderSlot: (name: string, props: object) => ReactNode
}

export type PageProps = RootStandardProps & PageInjected & ChildSlots & { t: Translate }

const JUMP_STATES: readonly AgentState[] = ['waiting', 'done', 'running']

interface Located {
  agent: AgentView
  worktree: WorktreeView
  project: ProjectView
  /** For a subagent: its parent, which the pane can go back to. */
  parent: { id: string; title: string } | null
}

export function GraphPage(props: PageProps) {
  const { t, actions, SessionProvider, renderSlot } = props
  const graph = props.useGraph(state => state)
  const sessions = props.useSessions(state => state.byId)
  const statuses = props.useSessionStatus(state => state)
  const workspaces = props.useWorkspaces(state => state)
  const seen = props.useSeen(state => state)
  const prefs = props.usePrefs(state => state)
  const now = useNow(5_000)
  // The model only needs minute precision (idle sessions age out); rows show seconds.
  const minute = Math.floor(now / 60_000) * 60_000
  const [flash, setFlash] = useState<string | null>(null)
  const [pane, setPane] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [focus, setFocus] = useState<{ key: string; lane: string } | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const lastJump = useRef<Partial<Record<AgentState, string>>>({})
  const locateRequest = props.useLocate(state => state)
  // A highlighted row scrolls into view once it is rendered (after a project switch, a render later).
  const reveal = useRef<string | null>(null)
  const highlight = (key: string): void => {
    reveal.current = key
    setFlash(key)
  }
  useEffect(() => {
    if (reveal.current === null) return
    const row = root.current?.querySelector(`[data-row="${CSS.escape(reveal.current)}"]`)
    if (row == null) return
    reveal.current = null
    row.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
  useEffect(() => {
    if (notice === null) return undefined
    const timer = setTimeout(() => setNotice(null), 4_000)
    return () => clearTimeout(timer)
  }, [notice])

  // You are in the worktree of the conversation you are looking at: dsh's main view first, then the pane.
  const you = useMemo(() => {
    const open = Object.values(sessions)
      .filter(summary => (summary.retainedBy?.mainView ?? 0) > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    return open?.id ?? pane
  }, [sessions, pane])

  // Projects that need you come first, in the order of DESIGN.md's ranking; the rest keep the Host's order.
  const views = useMemo(
    () => graph.projects
      .map(project => buildProject(project, { sessions, statuses, workspaces, seen, now: minute, you }))
      .map((view, index) => ({ view, index, rank: urgency(view) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map(entry => entry.view),
    [graph.projects, sessions, statuses, workspaces, seen, minute, you],
  )
  const selectedKey = views.length > 1 && views.some(view => view.key === prefs.project) ? prefs.project : 'all'
  const shown = selectedKey === 'all' ? views : views.filter(view => view.key === selectedKey)
  const sideBySide = shown.length > 1
  const totals = useMemo(() => sumCounts(shown), [shown])
  const vendors = useMemo(() => vendorsOf(views), [views])
  const located = useMemo(() => pane === null ? null : findAgent(views, pane), [views, pane])
  const viewsRef = useRef(views)
  viewsRef.current = views

  useEffect(() => {
    const unknown = shown.flatMap(view => view.worktrees.flatMap(wt => wt.agents.flatMap(agent => [agent, ...agent.subagents])
      .filter(agent => !agent.known).map(agent => agent.id)))
    if (unknown.length > 0) actions.hydrate(unknown.slice(0, 24))
  }, [shown, actions])

  // The pane holds its session while open.
  const [hold, setHold] = useState<SessionHold | null>(null)
  useEffect(() => {
    if (pane === null) {
      setHold(null)
      return undefined
    }
    const reference = actions.retain(pane)
    setHold(reference)
    return () => reference.release()
  }, [pane, actions])

  // A commit asked for from a conversation: show its project's full history, then the commit. One a
  // rebase, cherry-pick or amend rewrote is only an object now; the Host says which commit it
  // became (DESIGN.md "变基": references to old commits point to the new ones).
  useEffect(() => {
    if (locateRequest === null || graph.phase !== 'ready') return
    const { sha, rounds, origin } = locateRequest
    const successor = origin?.successor ?? null
    const object = origin?.commit ?? null
    const found = findCommit(graph.projects, sha) ?? (successor === null ? null : findCommit(graph.projects, successor.id))
    if (found === null) {
      if (origin === undefined) {
        actions.locateResolve(sha)
        return
      }
      const key = successor?.key ?? object?.key
      const older = graph.projects.filter(project => project.key === key && project.repo?.more === true)
      if (rounds < 3 && older.length > 0) {
        void Promise.all(older.map(project => actions.more(project.key))).finally(() => actions.locateRetry())
        return
      }
      if (successor !== null) setNotice(t('locate.rewritten', { sha: sha.slice(0, 7), id: successor.id.slice(0, 7) }))
      else setNotice(t(object === null ? 'locate.unknown' : 'locate.missing', { sha: sha.slice(0, 7) }))
      actions.locateClear()
      return
    }
    if (views.length > 1 && prefs.project !== found.project.key) actions.setPrefs({ project: found.project.key })
    highlight(`c:${found.commit.id}`)
    if (successor !== null && found.commit.id === successor.id) setNotice(t('locate.rewritten', { sha: sha.slice(0, 7), id: successor.id.slice(0, 7) }))
    actions.locateClear()
  }, [locateRequest, graph, views.length, prefs.project, actions, t])

  // A finished session stays "done" while its conversation is open for checking, and counts as
  // seen once the pane closes or moves on to another session.
  useEffect(() => {
    if (pane === null) return undefined
    return () => actions.markSeen(pane)
  }, [pane, actions])

  // Escape steps back (DESIGN.md): menus close themselves first, then the pane, then the focus, then the highlight.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (pane !== null && !root.current?.querySelector('.ag-pane')?.contains(document.activeElement)) setPane(null)
      else if (focus !== null) setFocus(null)
      else setFlash(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pane, focus])

  // The selected row stays in view when the pane narrows the graph.
  useEffect(() => {
    if (pane === null) return
    root.current?.querySelector(`[data-row="${CSS.escape(`a:${pane}`)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [pane])

  /**
   * Run a git quick action and report it with the commands that ran. A refusal (the Host found the
   * conditions changed) goes back to the menu, which shows the new reason instead of closing.
   */
  const runAction = useMemo(() => async (key: string, kind: ActionKind, branch: string, message?: string): Promise<{ refused?: Note } | void> => {
    const view = viewsRef.current.find(v => v.key === key)
    if (view === undefined) return { refused: { key: 'reason.gone' } }
    const label = actionLabel(t, kind, view.trunk)
    const worktree = view.worktrees.find(wt => wt.branch?.name === branch)?.name ?? ''
    let response: ActResponse
    try {
      response = await actions.act({
        key, action: kind, branch, ...(message === undefined ? {} : { message }), facts: factsFor(view, branch), sessions: sessionsOn(view, branch),
      })
    } catch (error) {
      setMenu(null)
      setToast({ id: Date.now(), tone: 'failed', title: t('git.failed', { action: label }), commands: [], output: error instanceof Error ? error.message : String(error) })
      return undefined
    }
    if (response.status === 'refused') return { refused: response.reason }
    const commands = response.steps.map(step => commandLine(step, displayPath))
    setMenu(null)
    setToast(response.status === 'done'
      ? { id: Date.now(), tone: 'done', title: t(`git.done.${kind}`, { branch, trunk: view.trunk ?? 'main', worktree }), commands }
      : { id: Date.now(), tone: 'failed', title: t('git.failed', { action: label }), commands, output: response.error })
    return undefined
  }, [actions, t])

  const projectActions: ProjectActions = useMemo(() => ({
    openAgent: id => setPane(current => current === id ? null : id),
    openMenu: (key, branch, x, y) => setMenu({ key, branch, x, y }),
    focus: (key, lane) => setFocus(current => current?.key === key && current.lane === lane ? null : { key, lane }),
    run: (key, kind, branch, message) => runAction(key, kind, branch, message),
    answer: async (agent, outcome) => {
      const pending = agent.pending as { answer?: (outcome: string) => Promise<void> } | null
      await pending?.answer?.(outcome)
    },
    more: key => actions.more(key),
    focusProject: key => actions.setPrefs({ project: key }),
    reasonText: pending => actions.reasonText(pending),
  }), [actions, runAction])
  const menuView = menu === null ? undefined : views.find(view => view.key === menu.key)

  /** Open the next agent in a state, cycling through them on repeated clicks. */
  const jump = (state: AgentState): void => {
    // A subagent waiting for you counts; its other states are its parent's business.
    const agents = shown.flatMap(view => view.worktrees.flatMap(wt => wt.agents.flatMap(agent => [
      ...(agent.state === state ? [{ id: agent.id, row: `a:${agent.id}` }] : []),
      ...(state === 'waiting' ? agent.subagents.filter(sub => sub.state === 'waiting').map(sub => ({ id: sub.id, row: `s:${sub.id}` })) : []),
    ])))
    if (agents.length === 0) return
    const previous = agents.findIndex(agent => agent.id === lastJump.current[state])
    const next = agents[(previous + 1) % agents.length] as { id: string; row: string }
    lastJump.current[state] = next.id
    highlight(next.row)
    setPane(next.id)
  }

  let body: ReactNode
  if (graph.projects.length === 0) {
    body = (
      <p className="ag-empty">
        {graph.phase === 'error' ? t('load.failed', { message: graph.error ?? '' }) : graph.phase === 'ready' ? t('empty') : t('loading')}
      </p>
    )
  } else {
    body = (
      <div className={`ag-columns${sideBySide ? ' is-side-by-side' : ''}`}>
        {shown.map(view => (
          <ProjectColumn
            key={view.key} view={view} prefs={prefs} compact={sideBySide} t={t} now={now}
            selected={pane} flash={flash} focus={focus?.key === view.key ? focus.lane : null} actions={projectActions}
          />
        ))}
      </div>
    )
  }

  return (
    <div className="ag-root" ref={root}>
      <style>{css}</style>
      <header className="ag-head">
        <h1>{t('panel')}</h1>
        {views.length > 1 && (
          <nav className="ag-projects" aria-label={t('panel')}>
            <button type="button" aria-pressed={selectedKey === 'all'} onClick={() => actions.setPrefs({ project: 'all' })}>{t('all')}</button>
            {views.map(view => (
              <button key={view.key} type="button" aria-pressed={selectedKey === view.key} onClick={() => actions.setPrefs({ project: view.key })}>
                {view.title}
                {view.counts.waiting > 0
                  ? <span className="ag-badge">{view.counts.waiting}</span>
                  : view.counts.running > 0 && <span className="ag-dot" />}
              </button>
            ))}
          </nav>
        )}
        <div className="ag-summary">
          {JUMP_STATES.map(state => totals[state] > 0 && (
            <button key={state} type="button" className={`ag-chip is-${state}`} title={t('status.jump', { state: t(`state.${state}`) })} onClick={() => jump(state)}>
              <i />{t(`status.${state}`, { count: totals[state] })}
            </button>
          ))}
        </div>
        <span className="ag-spacer" />
        {vendors.length > 1 && (
          <div className="ag-filter" role="group" aria-label={t('filter.label')} title={t('filter.label')}>
            {vendors.map((vendor) => {
              const dimmed = prefs.dimmed.includes(vendor.id)
              return (
                <button
                  key={vendor.id} type="button" className="ag-chip" aria-pressed={!dimmed}
                  onClick={() => actions.setPrefs({ dimmed: dimmed ? prefs.dimmed.filter(id => id !== vendor.id) : [...prefs.dimmed, vendor.id] })}
                >
                  <VendorAvatar vendor={vendor} size={14} />{vendor.name}
                </button>
              )
            })}
          </div>
        )}
        <LocateField t={t} onLocate={actions.locate} />
        <span className="ag-label" id="ag-color-label">{t('color.label')}</span>
        <div className="ag-seg" role="group" aria-labelledby="ag-color-label">
          <button type="button" aria-pressed={prefs.color === 'agent'} onClick={() => actions.setPrefs({ color: 'agent' })}>{t('color.agent')}</button>
          <button type="button" aria-pressed={prefs.color === 'branch'} onClick={() => actions.setPrefs({ color: 'branch' })}>{t('color.branch')}</button>
        </div>
        <Options t={t} prefs={prefs} setPrefs={actions.setPrefs} />
      </header>
      {graph.error !== null && graph.projects.length > 0 && <p className="ag-banner" role="status">{t('load.retrying', { message: graph.error })}</p>}
      {notice !== null && <p className="ag-banner" role="status">{notice}</p>}
      {locateRequest !== null && locateRequest.rounds > 0 && notice === null && (
        <p className="ag-banner" role="status">{t('locate.searching', { sha: locateRequest.sha.slice(0, 7) })}</p>
      )}
      <div className="ag-body">
        <div className="ag-scroll">{body}</div>
        {prefs.showLegend && (
          <Legend t={t} vendors={vendors} color={prefs.color} trunk={shown[0]?.trunk ?? 'main'} onClose={() => actions.setPrefs({ showLegend: false })} />
        )}
        {pane !== null && (
          <aside className="ag-pane" aria-label={located?.agent.title ?? sessions[pane]?.displayTitle ?? ''}>
            <PaneHeader
              t={t} now={now} located={located} title={sessions[pane]?.displayTitle ?? pane}
              onClose={() => setPane(null)} onBack={id => setPane(id)}
              onOpenMain={() => { actions.openInMain(pane); setPane(null) }}
            />
            <div className="ag-pane-body">
              {hold !== null && (
                <SessionProvider session={hold}>
                  {renderSlot(CONVERSATION_SLOT, {})}
                </SessionProvider>
              )}
            </div>
          </aside>
        )}
      </div>
      {menu !== null && menuView !== undefined && (
        <GitMenu
          t={t} view={menuView} target={menu} onClose={() => setMenu(null)}
          onRun={(kind, message) => runAction(menu.key, kind, menu.branch, message)}
        />
      )}
      {toast !== null && <Toast key={toast.id} toast={toast} t={t} onClose={() => setToast(null)} />}
    </div>
  )
}

interface PaneHeaderProps {
  t: Translate
  now: number
  located: Located | null
  title: string
  onClose: () => void
  onOpenMain: () => void
  onBack: (sessionId: string) => void
}

/** Harness, role, state and task; then project, worktree, branch (DESIGN.md "会话侧栏"). */
function PaneHeader({ t, now, located, title, onClose, onOpenMain, onBack }: PaneHeaderProps) {
  const agent = located?.agent
  const time = agent?.since == null ? '' : agent.state === 'running' || agent.state === 'waiting' ? elapsed(t, now - agent.since) : age(t, agent.since, now)
  return (
    <header className="ag-pane-head">
      <div className="ag-line">
        {agent !== undefined && <span className="ag-vendor" style={{ color: seriesColor(agent.vendor.series) }}>{agent.vendor.name}</span>}
        {agent?.model != null && <span className="ag-model">{agent.model}</span>}
        {agent?.role != null && <span className="ag-tag">{agent.role}</span>}
        {located?.parent != null && <span className="ag-tag">{t('pane.subagent')}</span>}
        {agent !== undefined && (
          <span className={`ag-state is-${agent.failed ? 'failed' : agent.state}`}>
            {agent.failed ? t('state.failed') : t(`state.${agent.state}`)}{time === '' ? '' : ` · ${time}`}
          </span>
        )}
        <span className="ag-spacer" />
        <button type="button" className="ag-chip" onClick={onOpenMain}>{t('pane.openMain')}</button>
        <button type="button" className="ag-icon-btn" aria-label={t('pane.close')} title={t('pane.close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" /></svg>
        </button>
      </div>
      {located?.parent != null && (
        <button type="button" className="ag-pane-back" onClick={() => onBack(located.parent?.id ?? '')}>
          {t('pane.back', { title: located.parent.title })}
        </button>
      )}
      <div className="ag-pane-title" title={title}>{agent?.title ?? title}</div>
      {located !== null && (
        <div className="ag-line ag-pane-where">
          <span>{located.project.title}</span>
          <span aria-hidden>/</span>
          <span>{located.worktree.primary ? t('wt.primary') : located.worktree.name}</span>
          {located.worktree.branch !== null && (
            <>
              <span aria-hidden>/</span>
              <span className="ag-mono">{located.worktree.branch.name}</span>
            </>
          )}
        </div>
      )}
    </header>
  )
}

/** A project's most urgent agent: waiting, done, running, idle; projects without agents last. */
function urgency(view: ProjectView): number {
  if (view.counts.waiting > 0) return 0
  if (view.counts.done > 0) return 1
  if (view.counts.running > 0) return 2
  if (view.counts.idle > 0) return 3
  return 4
}

/** "Find commit": paste a commit id, press Enter. */
function LocateField({ t, onLocate }: { t: Translate; onLocate: (sha: string) => void }) {
  const [value, setValue] = useState('')
  const sha = commitIdIn(value)
  return (
    <form
      className="ag-locate-field" role="search" title={t('locate.hint')}
      onSubmit={(event) => {
        event.preventDefault()
        if (sha === null) return
        onLocate(sha)
        setValue('')
      }}
    >
      <input
        type="search" value={value} spellCheck={false} placeholder={t('locate.placeholder')} aria-label={t('locate.hint')}
        aria-invalid={value !== '' && sha === null} onChange={event => setValue(event.target.value)}
      />
    </form>
  )
}

function findCommit(projects: readonly ProjectGraph[], sha: string): { project: ProjectGraph; commit: CommitInfo } | null {
  for (const project of projects) {
    const commit = project.repo?.commits.find(c => c.id.startsWith(sha))
    if (commit !== undefined) return { project, commit }
  }
  return null
}

function findAgent(views: readonly ProjectView[], sessionId: string): Located | null {
  for (const project of views) {
    for (const worktree of project.worktrees) {
      for (const agent of worktree.agents) {
        if (agent.id === sessionId) return { agent, worktree, project, parent: null }
        const sub = agent.subagents.find(s => s.id === sessionId)
        if (sub === undefined) continue
        const parent = sub.parentId === agent.id ? agent : agent.subagents.find(s => s.id === sub.parentId) ?? agent
        return { agent: sub, worktree, project, parent: { id: parent.id, title: parent.title } }
      }
    }
  }
  return null
}

function Options({ t, prefs, setPrefs }: { t: Translate; prefs: Prefs; setPrefs: PageActions['setPrefs'] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent | KeyboardEvent): void => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return
        event.preventDefault()
        setOpen(false)
      } else if (!ref.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close, true)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close, true)
    }
  }, [open])
  return (
    <div className="ag-options" ref={ref}>
      <button type="button" className="ag-icon-btn" aria-label={t('options')} title={t('options')} aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 16 16" aria-hidden><circle cx="3.5" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="12.5" cy="8" r="1.2" /></svg>
      </button>
      {open && (
        <div className="ag-menu" role="menu">
          <label className="ag-menu-item" role="menuitemcheckbox" aria-checked={prefs.showWorktrees}>
            <input type="checkbox" checked={prefs.showWorktrees} onChange={event => setPrefs({ showWorktrees: event.target.checked })} />
            {t('toggle.worktrees')}
          </label>
          <label className="ag-menu-item" role="menuitemcheckbox" aria-checked={prefs.showSubagents}>
            <input type="checkbox" checked={prefs.showSubagents} onChange={event => setPrefs({ showSubagents: event.target.checked })} />
            {t('toggle.subagents')}
          </label>
          <label className="ag-menu-item" role="menuitemcheckbox" aria-checked={prefs.showLegend}>
            <input type="checkbox" checked={prefs.showLegend} onChange={event => setPrefs({ showLegend: event.target.checked })} />
            {t('toggle.legend')}
          </label>
          <label className="ag-menu-item" role="menuitemcheckbox" aria-checked={prefs.openAtStart}>
            <input type="checkbox" checked={prefs.openAtStart} onChange={event => setPrefs({ openAtStart: event.target.checked })} />
            {t('option.openAtStart')}
          </label>
        </div>
      )}
    </div>
  )
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

function sumCounts(views: readonly ProjectView[]): Record<AgentState, number> {
  const totals: Record<AgentState, number> = { waiting: 0, done: 0, running: 0, idle: 0 }
  for (const view of views) for (const state of Object.keys(totals) as AgentState[]) totals[state] += view.counts[state]
  return totals
}

function vendorsOf(views: readonly ProjectView[]): Vendor[] {
  const found = new Map<string, Vendor>()
  for (const view of views) for (const wt of view.worktrees) for (const agent of wt.agents) found.set(agent.vendor.id, agent.vendor)
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}
