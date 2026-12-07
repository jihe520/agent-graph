/** One project's column: its header, the lanes, and the rows beside them. */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { isSyntheticLane, laneLabel } from '../shared/lanes.ts'
import type { ActionKind, Note } from '../shared/actions.ts'
import type { CommitInfo } from '../shared/protocol.ts'
import { isApproval, type PendingApproval, type Translate } from './dsh.ts'
import { age, displayPath, elapsed, shortSha } from './format.ts'
import { edgesOf, laneX, layoutProject, PAD, LANE_W, ROW_H, type AgentRow, type CommitRow, type Layout, type SubRow, type WorktreeRow, type YouRow } from './layout.ts'
import { AgentBead, CommitDot, FolderIcon, RepoIcon, seriesColor, SubagentDot, VendorAvatar, WorktreeMark } from './marks.tsx'
import { actionsFor, noteText } from './menu.tsx'
import type { AgentView, CommitAuthor, ProjectView, WorktreeView } from './model.ts'
import type { Prefs } from './prefs.ts'
import { UNKNOWN_VENDOR, vendorOf, type Vendor } from './vendor.ts'

export interface ProjectActions {
  openAgent(sessionId: string): void
  /** Open the git menu for a branch at the pointer. */
  openMenu(key: string, branch: string, x: number, y: number): void
  /** Focus a branch (click again to clear). */
  focus(key: string, lane: string): void
  /** Run a git quick action directly (the row buttons). */
  run(key: string, kind: ActionKind, branch: string, message?: string): Promise<{ refused?: Note } | void>
  answer(agent: AgentView, outcome: 'allowed-once' | 'rejected'): Promise<void>
  more(key: string): Promise<void>
  focusProject(key: string): void
  /** The request's reason in the reader's language. */
  reasonText(pending: PendingApproval): string
}

interface Props {
  view: ProjectView
  prefs: Prefs
  compact: boolean
  t: Translate
  now: number
  selected: string | null
  flash: string | null
  /** The focused branch lane in this project. */
  focus: string | null
  actions: ProjectActions
}

export function ProjectColumn({ view, prefs, compact, t, now, selected, flash, focus, actions }: Props) {
  // While the pointer is over the band, rows keep the order they were shown in, so a row does not
  // slide away under it after an approval or a state change; the band re-sorts once it leaves.
  const [holding, setHolding] = useState(false)
  const held = useHeldOrder(view, holding)
  const layout = useMemo(
    () => layoutProject(held, { showWorktrees: prefs.showWorktrees, showSubagents: prefs.showSubagents, compact }),
    [held, prefs.showWorktrees, prefs.showSubagents, compact],
  )
  // Lane width only grows while the page is open, so the column does not jump as lanes come and go.
  const widest = useRef(0)
  widest.current = Math.max(widest.current, layout.lanes)
  const gx = PAD * 2 + widest.current * LANE_W
  const colors = useLaneColors(view, layout, prefs)
  const dimmed = new Set(prefs.dimmed)
  const counts = view.counts
  // Focus: the branch and the branches its subagents work on stay; everything else fades (DESIGN.md "graph").
  const focused = useMemo(() => {
    if (focus === null) return null
    const lanes = new Set([focus])
    for (const wt of view.worktrees) {
      if (wt.lane !== focus) continue
      for (const agent of wt.agents) for (const sub of agent.subagents) if (sub.elsewhere !== null) lanes.add(sub.elsewhere.lane)
    }
    return lanes
  }, [focus, view])
  const faded = (lane: string): boolean => focused !== null && !focused.has(lane)
  // Rows that were not there before slide in; the first render shows everything as is.
  const known = useRef<Set<string> | null>(null)
  const fresh = (key: string): boolean => known.current !== null && !known.current.has(key)
  useEffect(() => {
    known.current = new Set(layout.rows.map(row => row.key))
  }, [layout])
  const cls = (row: { key: string; lane: string }): string => `${faded(row.lane) ? ' ag-unfocused' : ''}${fresh(row.key) ? ' is-new' : ''}`

  return (
    <section className="ag-project" aria-label={view.title}>
      <header className="ag-project-head">
        <RepoIcon />
        <span className="ag-project-title">{view.title}</span>
        <span className="ag-project-path" title={view.path}><bdi>{displayPath(view.path)}</bdi></span>
        <span className="ag-spacer" />
        {counts.waiting > 0 && <span className="ag-count is-waiting">{t('status.waiting', { count: counts.waiting })}</span>}
        {counts.done > 0 && <span className="ag-count is-done">{t('status.done', { count: counts.done })}</span>}
        {counts.running > 0 && <span className="ag-count is-running">{t('status.running', { count: counts.running })}</span>}
        {view.repo !== null && <span className="ag-count">{t('project.worktrees', { count: view.repo.worktrees.length })}</span>}
      </header>
      {view.problem !== null && (
        <p className={`ag-problem${view.repo === null ? '' : ' is-stale'}`}>{t(`problem.${view.problem.kind}`, { message: view.problem.message ?? '' })}</p>
      )}
      <div className="ag-graph" style={{ height: layout.height }}>
        {layout.bandCount > 0 && (
          <div className="ag-band" style={{ height: layout.bandBottom }} onPointerEnter={() => setHolding(true)} onPointerLeave={() => setHolding(false)}>
            {layout.rows.slice(0, layout.bandCount).map((row) => {
              const style = { top: row.y - row.height / 2, height: row.height, paddingLeft: gx }
              if (row.kind === 'wt') return <WorktreeLine key={row.key} row={row} style={style} t={t} view={view} color={colors.lane(row.lane)} actions={actions} extra={cls(row)} />
              if (row.kind === 'sub') {
                return (
                  <SubagentLine
                    key={row.key} row={row} style={style} t={t} now={now} actions={actions} extra={cls(row)}
                    selected={selected === row.sub.id} flash={flash === row.key} dim={dimmed.has(row.sub.vendor.id)} color={colors.lane(row.lane)}
                  />
                )
              }
              if (row.kind === 'you') return <YouLine key={row.key} row={row} style={style} t={t} extra={cls(row)} />
              if (row.kind !== 'agent') return null
              return (
                <AgentLine
                  key={row.key} row={row} style={style} t={t} now={now} actions={actions} view={view} extra={cls(row)}
                  selected={selected === row.agent.id} flash={flash === row.key} dim={dimmed.has(row.agent.vendor.id)}
                  showWorktree={!prefs.showWorktrees && row.lead} trunk={view.trunk} laneColor={colors.lane(row.lane)}
                />
              )
            })}
          </div>
        )}
        {layout.rows.slice(layout.bandCount).map((row) => {
          if (row.kind !== 'commit') return null
          const style = { top: row.y - row.height / 2, height: row.height, paddingLeft: gx }
          return <CommitLine key={row.key} row={row} style={style} t={t} now={now} view={view} colors={colors} flash={flash === row.key} actions={actions} extra={cls(row)} />
        })}
        <Lanes layout={layout} width={gx} colors={colors} dimmed={dimmed} view={view} faded={faded} fresh={fresh} />
      </div>
      {compact && layout.folded + (view.repo?.more === true ? 1 : 0) > 0 && (
        <button type="button" className="ag-more" onClick={() => actions.focusProject(view.key)}>
          {t('history.folded', { count: `${String(layout.folded)}${view.repo?.more === true ? '+' : ''}` })}
        </button>
      )}
      {!compact && view.repo?.more === true && <MoreButton t={t} onMore={() => actions.more(view.key)} />}
    </section>
  )
}

/** Keep the band's worktree and agent order while `holding`; new arrivals go on top. */
function useHeldOrder(view: ProjectView, holding: boolean): ProjectView {
  const order = useRef<{ worktrees: string[]; agents: Map<string, string[]> }>({ worktrees: [], agents: new Map() })
  return useMemo(() => {
    if (!holding) {
      order.current = {
        worktrees: view.worktrees.map(wt => wt.path),
        agents: new Map(view.worktrees.map(wt => [wt.path, wt.agents.map(a => a.id)])),
      }
      return view
    }
    const rank = (list: readonly string[], id: string): number => {
      const i = list.indexOf(id)
      return i < 0 ? -1 : i
    }
    const worktrees: WorktreeView[] = [...view.worktrees]
      .sort((a, b) => rank(order.current.worktrees, a.path) - rank(order.current.worktrees, b.path))
      .map((wt) => {
        const last = order.current.agents.get(wt.path) ?? []
        return { ...wt, agents: [...wt.agents].sort((a, b) => rank(last, a.id) - rank(last, b.id)) }
      })
    return { ...view, worktrees }
  }, [view, holding])
}

function MoreButton({ t, onMore }: { t: Translate; onMore: () => Promise<void> }) {
  const [state, setState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null })
  return (
    <button
      type="button" className="ag-more" disabled={state.loading} aria-busy={state.loading}
      onClick={() => {
        setState({ loading: true, error: null })
        onMore().then(
          () => setState({ loading: false, error: null }),
          (error: unknown) => setState({ loading: false, error: error instanceof Error ? error.message : String(error) }),
        )
      }}
    >
      {state.loading ? t('history.loading') : state.error !== null ? t('history.failed', { message: state.error }) : t('history.more')}
    </button>
  )
}

interface LaneColors {
  lane(key: string): string
  /** Color of a commit dot: its author in "by model" coloring, its lane otherwise. */
  commit(commit: CommitInfo): string
  author(commit: CommitInfo): Vendor | 'you' | 'other'
  /** Model family working on a lane, for dimming. */
  owner(key: string): Vendor | undefined
}

function useLaneColors(view: ProjectView, layout: Layout, prefs: Prefs): LaneColors {
  // Branch coloring gives each lane the next series color the first time it is seen, and keeps it.
  const assigned = useRef(new Map<string, number>())
  return useMemo(() => {
    const owners = new Map<string, Vendor>()
    for (const wt of view.worktrees) {
      const first = wt.agents[0]
      if (first !== undefined) owners.set(wt.lane, first.vendor)
    }
    for (const key of layout.lane.keys()) {
      if (key !== view.trunk && !assigned.current.has(key)) assigned.current.set(key, 1 + (assigned.current.size % 6))
    }
    const user = view.repo?.user
    const author = (commit: CommitInfo): Vendor | 'you' | 'other' => {
      if (commit.session !== undefined) return view.authors.get(commit.session)?.vendor ?? UNKNOWN_VENDOR
      for (const coAuthor of commit.coAuthors) {
        const vendor = vendorOf({ provider: '', model: coAuthor })
        if (vendor !== UNKNOWN_VENDOR && !vendor.id.startsWith('other:')) return vendor
      }
      const mine = (user?.email != null && commit.email === user.email) || (user?.name != null && commit.author === user.name)
      return mine ? 'you' : 'other'
    }
    const lane = (key: string): string => {
      if (key === view.trunk) return 'var(--ag-trunk)'
      if (prefs.color === 'branch') return seriesColor(assigned.current.get(key) ?? 0)
      const owner = owners.get(key)
      return owner === undefined ? 'var(--ag-quiet)' : seriesColor(owner.series)
    }
    return {
      lane,
      author,
      owner: key => owners.get(key),
      commit(commit) {
        if (prefs.color === 'branch') return lane(commit.lane)
        const who = author(commit)
        return who === 'you' ? 'var(--ag-human)' : who === 'other' ? 'var(--ag-other)' : seriesColor(who.series)
      },
    }
  }, [view, layout, prefs.color])
}

interface LanesProps {
  layout: Layout
  width: number
  colors: LaneColors
  dimmed: Set<string>
  view: ProjectView
  faded: (lane: string) => boolean
  fresh: (key: string) => boolean
}

function Lanes({ layout, width, colors, dimmed, view, faded, fresh }: LanesProps) {
  const bottom = layout.height
  const edges = edgesOf(layout, bottom)
  const x = (key: string): number => laneX(layout.lane.get(key) ?? 0)
  const laneDim = (key: string): boolean => {
    const owner = colors.owner(key)
    return owner !== undefined && dimmed.has(owner.id)
  }
  const fadeId = `ag-fade-${view.key.replace(/[^a-z0-9]/gi, '')}`
  return (
    <svg className="ag-lanes" width={width} height={Math.max(1, bottom)} viewBox={`0 0 ${String(width)} ${String(Math.max(1, bottom))}`} aria-hidden>
      <defs>
        <linearGradient id={fadeId} x1="0" y1={bottom - 2 * ROW_H.commit} x2="0" y2={bottom} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <mask id={`${fadeId}-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={bottom}>
          <rect x="0" y="0" width={width} height={bottom} fill={`url(#${fadeId})`} />
        </mask>
      </defs>
      <g fill="none" strokeWidth={1.5} strokeLinecap="round">
        {edges.map(edge => (
          <path
            key={edge.key} d={edge.d} stroke={colors.lane(edge.lane)}
            className={[laneDim(edge.lane) ? 'ag-dim' : '', faded(edge.lane) ? 'ag-unfocused' : ''].join(' ').trim() || undefined}
            strokeDasharray={edge.style === 'dashed' ? '2 5' : edge.style === 'dotted' ? '1 4' : undefined} mask={edge.open ? `url(#${fadeId}-mask)` : undefined}
          />
        ))}
      </g>
      {layout.rows.map((row) => {
        let mark
        if (row.kind === 'commit') mark = <CommitDot x={x(row.lane)} y={row.y} color={colors.commit(row.commit)} merge={row.commit.parents.length > 1} dim={laneDim(row.lane)} />
        else if (row.kind === 'wt') mark = <WorktreeMark x={x(row.lane)} y={row.y} color={row.wt.merged ? 'var(--ag-retired)' : colors.lane(row.lane)} />
        else if (row.kind === 'sub') mark = <SubagentDot x={x(row.lane)} y={row.y} agent={row.sub} dim={dimmed.has(row.sub.vendor.id)} />
        else if (row.kind === 'you') mark = null
        else mark = <AgentBead x={x(row.lane)} y={row.y} agent={row.agent} lead={row.lead} dim={dimmed.has(row.agent.vendor.id)} />
        const className = [faded(row.lane) ? 'ag-unfocused' : '', fresh(row.key) ? 'ag-pop' : ''].join(' ').trim()
        return (
          <g key={row.key} className={className || undefined} style={fresh(row.key) ? { transformOrigin: `${String(x(row.lane))}px ${String(row.y)}px` } : undefined}>
            {mark}
          </g>
        )
      })}
    </svg>
  )
}

type RowStyle = { top: number; height: number; paddingLeft: number }

function BranchPill({ name, color, worktree, t }: { name: string; color: string; worktree?: string | undefined; t: Translate }) {
  const synthetic = isSyntheticLane(name)
  return (
    <span className={`ag-pill${synthetic ? ' is-gone' : ''}`} style={{ '--ag-c': color } as CSSProperties} data-branch={synthetic ? undefined : name}
      title={worktree === undefined ? laneLabel(name) : `${laneLabel(name)} · ${t('wt.checkedOut', { name: worktree })}`}>
      {worktree !== undefined && <FolderIcon />}
      <span>{laneLabel(name)}</span>
    </span>
  )
}

function WorktreeLine({ row, style, t, view, color, actions, extra }: { row: WorktreeRow; style: RowStyle; t: Translate; view: ProjectView; color: string; actions: ProjectActions; extra: string }) {
  const { wt } = row
  const trunk = view.trunk
  const branch = wt.branch?.name
  const behind = wt.branch !== null && wt.branch.name !== trunk && !wt.merged ? wt.branch.behind : 0
  const unpushed = wt.branch?.upstream !== null && wt.branch !== null ? wt.branch.upstreamAhead : 0
  return (
    <div
      className={`ag-row ag-row-wt${wt.merged ? ' is-merged' : ''}${extra}`} style={style} data-row={row.key}
      onClick={() => actions.focus(view.key, wt.lane)}
      onContextMenu={branch === undefined ? undefined : (event) => { event.preventDefault(); actions.openMenu(view.key, branch, event.clientX, event.clientY) }}
    >
      <span className="ag-wt-name" title={wt.path}>{wt.name}</span>
      {wt.primary && <span className="ag-tag">{t('wt.primary')}</span>}
      {wt.branch !== null
        ? <BranchPill name={wt.branch.name} color={color} t={t} />
        : wt.head !== null && <span className="ag-tag">{t('wt.detached')}</span>}
      {behind > 0 && trunk !== null && <span className="ag-behind" title={t('wt.behind', { trunk, count: behind })}>↓{behind}</span>}
      {unpushed > 0 && <span className="ag-behind" title={t('wt.unpushed', { count: unpushed })}>↑{unpushed}</span>}
      <span className="ag-spacer" />
      <WorktreeStatus wt={wt} t={t} trunk={trunk} />
      {/* A merged worktree has done its job; DESIGN.md puts its removal on the row. */}
      {wt.merged && branch !== undefined && <RowAction t={t} view={view} branch={branch} kind="remove-worktree" actions={actions} />}
    </div>
  )
}

/** A quick action as a button on a row: same rules, reasons and confirmation as the menu. */
function RowAction({ t, view, branch, kind, actions }: { t: Translate; view: ProjectView; branch: string; kind: ActionKind; actions: ProjectActions }) {
  const state = useMemo(() => actionsFor(view, branch).find(a => a.kind === kind), [view, branch, kind])
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<Note | null>(null)
  if (state === undefined) return null
  const reason = refused ?? state.reason
  const label = t(`git.short.${kind}`, { trunk: view.trunk ?? 'main' })
  return (
    <button
      type="button" className={`ag-btn${armed ? ' is-armed' : ''}`} disabled={!state.available || busy || refused !== null}
      title={reason !== undefined ? noteText(t, reason) : noteText(t, state.hint)}
      onClick={(event) => {
        event.stopPropagation()
        if (state.confirm && !armed) {
          setArmed(true)
          setTimeout(() => setArmed(false), 4_000)
          return
        }
        setBusy(true)
        actions.run(view.key, kind, branch).then((outcome) => {
          if (outcome?.refused !== undefined) setRefused(outcome.refused)
        }).finally(() => setBusy(false))
      }}
    >
      {busy ? t('git.running') : armed ? t('git.confirmShort') : label}
    </button>
  )
}

function WorktreeStatus({ wt, t, trunk }: { wt: WorktreeView; t: Translate; trunk: string | null }) {
  if (wt.prunable) return <span className="ag-muted">{t('wt.prunable')}</span>
  if (wt.merged) return <span className="ag-muted">{t('wt.merged', { trunk: trunk ?? 'main' })}</span>
  const changes = wt.changes
  const dirty = changes !== null && (changes.files > 0 || changes.untracked > 0)
  return (
    <span className="ag-wt-status">
      {dirty
        ? (
          <span className="ag-diff" title={t('wt.changes', { files: changes.files + changes.untracked })}>
            {changes.files > 0 && <span className="ag-add">+{changes.added}</span>}
            {changes.files > 0 && <span className="ag-del">−{changes.deleted}</span>}
            {changes.untracked > 0 && <span className="ag-untracked" title={t('wt.untracked', { count: changes.untracked })}>?{changes.untracked}</span>}
          </span>
        )
        : changes !== null && <span className="ag-muted">{t('wt.noChanges')}</span>}
      {wt.agents.length === 0 && <span className="ag-muted">{t('wt.noAgents')}</span>}
    </span>
  )
}

interface AgentLineProps {
  row: AgentRow
  style: RowStyle
  t: Translate
  now: number
  actions: ProjectActions
  view: ProjectView
  extra: string
  selected: boolean
  flash: boolean
  dim: boolean
  showWorktree: boolean
  trunk: string | null
  laneColor: string
}

function AgentLine({ row, style, t, now, actions, view, extra, selected, flash, dim, showWorktree, trunk, laneColor }: AgentLineProps) {
  const { agent, wt } = row
  const stateLabel = agent.failed ? t('state.failed') : t(`state.${agent.state}`)
  const time = agent.since === null ? '' : agent.state === 'running' || agent.state === 'waiting' ? elapsed(t, now - agent.since) : age(t, agent.since, now)
  const className = `ag-row ag-row-agent is-${agent.state}${agent.failed ? ' is-failed' : ''}${showWorktree ? ' is-group' : ''}${selected ? ' is-selected' : ''}${flash ? ' is-flash' : ''}${dim ? ' ag-dim' : ''}${extra}`
  // The whole row opens the conversation for the pointer; the title is the keyboard and screen-reader control.
  return (
    <div
      className={className} style={style} data-row={row.key} onClick={() => actions.openAgent(agent.id)}
      onContextMenu={wt.branch === null ? undefined : (event) => { event.preventDefault(); actions.openMenu(view.key, wt.branch?.name ?? '', event.clientX, event.clientY) }}
    >
      <div className="ag-line">
        <span className="ag-vendor" style={{ color: seriesColor(agent.vendor.series) }} title={agent.model ?? undefined}>{agent.vendor.name}</span>
        {agent.role !== null && <span className="ag-tag">{agent.role}</span>}
        <span className={`ag-state is-${agent.failed ? 'failed' : agent.state}`}>{stateLabel}{time === '' ? '' : ` · ${time}`}</span>
        <button
          type="button" className="ag-title" title={agent.title} aria-pressed={selected}
          onClick={(event) => { event.stopPropagation(); actions.openAgent(agent.id) }}
        >
          {agent.title}
        </button>
        {showWorktree && (
          <>
            <span className="ag-spacer" />
            {wt.branch !== null && <BranchPill name={wt.branch.name} color={laneColor} t={t} />}
            <WorktreeStatus wt={wt} t={t} trunk={trunk} />
          </>
        )}
      </div>
      <div className="ag-line ag-line-2">
        <AgentDetail agent={agent} t={t} now={now} actions={actions} />
        {/* The first agent of a worktree finishing is the moment to merge (DESIGN.md "行"). */}
        {row.lead && agent.state === 'done' && !agent.failed && wt.branch !== null && wt.branch.name !== trunk && !wt.merged && (
          <><span className="ag-spacer" /><RowAction t={t} view={view} branch={wt.branch.name} kind="merge" actions={actions} /></>
        )}
      </div>
    </div>
  )
}

function AgentDetail({ agent, t, now, actions }: { agent: AgentView; t: Translate; now: number; actions: ProjectActions }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (agent.state === 'waiting') {
    const pending = agent.pending
    if (isApproval(pending)) {
      const answer = (outcome: 'allowed-once' | 'rejected') => (event: MouseEvent) => {
        event.stopPropagation()
        setBusy(true)
        setError(null)
        actions.answer(agent, outcome).catch((reason: unknown) => {
          setError(t('agent.answerFailed', { message: reason instanceof Error ? reason.message : String(reason) }))
        }).finally(() => setBusy(false))
      }
      const reason = actions.reasonText(pending)
      return (
        <>
          <span className="ag-ask" title={reason}>
            {agent.step !== null && agent.step.detail !== ''
              ? <><span className="ag-step-tool">{agent.step.tool}</span><span className="ag-ask-command">{agent.step.detail}</span></>
              : <span className="ag-ask-tool">{t('agent.wants', { tool: pending.toolName })}</span>}
            {reason !== '' && <span className="ag-ask-reason">{reason}</span>}
          </span>
          {error !== null && <span className="ag-error" role="alert">{error}</span>}
          <span className="ag-spacer" />
          {/* Same order and words as dsh's own approval card. */}
          <button type="button" className="ag-btn" disabled={busy || !pending.answerable} onClick={answer('rejected')}>{t('agent.reject')}</button>
          <button type="button" className="ag-btn is-primary" disabled={busy || !pending.answerable} onClick={answer('allowed-once')}>{t('agent.allow')}</button>
        </>
      )
    }
    const kind = pending?.kind
    return <span className="ag-ask-tool">{t(kind === 'question' ? 'agent.question' : kind === 'plan-review' ? 'agent.planReview' : 'agent.input')}</span>
  }
  if (agent.state === 'running') {
    if (agent.step === null) return <span className="ag-muted">{t('agent.thinking')}</span>
    return (
      <span className="ag-step" title={agent.step.detail}>
        <span className="ag-step-tool">{agent.step.tool}</span>
        {agent.step.detail !== '' && <span className="ag-step-detail">{agent.step.detail}</span>}
      </span>
    )
  }
  if (!agent.known) return <span className="ag-muted">{t('agent.lastPrompt', { time: age(t, agent.updatedAt, now) })}</span>
  if (agent.lastEnd === null) return <span className="ag-muted">{t('agent.notStarted')}</span>
  // Done or idle: what it said at the end of its last turn, the result summary.
  if (agent.lastEnd.summary !== null && agent.lastEnd.reason === 'completed') {
    return <span className={`ag-summary-text${agent.state === 'done' ? ' is-done' : ''}`} title={agent.lastEnd.summary}>{agent.lastEnd.summary}</span>
  }
  return (
    <span className="ag-muted">
      {t('agent.ended', { reason: t(`reason.${agent.lastEnd.reason}`) })} · {age(t, agent.lastEnd.at, now)}
    </span>
  )
}

function CommitLine({ row, style, t, now, view, colors, flash, actions, extra }: { row: CommitRow; style: RowStyle; t: Translate; now: number; view: ProjectView; colors: LaneColors; flash: boolean; actions: ProjectActions; extra: string }) {
  const { commit } = row
  const tips = view.branchTips.get(commit.id) ?? []
  const tags = view.tags.get(commit.id) ?? []
  // A deleted branch keeps its name on its newest commit, dimmed.
  const gone = isSyntheticLane(commit.lane) && !commit.lane.startsWith('~HEAD@') && view.commits.find(c => c.lane === commit.lane) === commit
  const who = colors.author(commit)
  const by = commit.session === undefined ? undefined : view.authors.get(commit.session)
  return (
    <div
      className={`ag-row ag-row-commit${flash ? ' is-flash' : ''}${extra}`} style={style} data-row={row.key}
      onClick={() => actions.focus(view.key, commit.lane)}
      onContextMenu={tips.length === 0 ? undefined : (event) => {
        // The label under the pointer, or the row's first branch label.
        const pill = (event.target as Element).closest<HTMLElement>('[data-branch]')
        const branch = pill?.dataset.branch ?? tips[0]
        if (branch === undefined) return
        event.preventDefault()
        actions.openMenu(view.key, branch, event.clientX, event.clientY)
      }}
    >
      {tips.map(name => <BranchPill key={name} name={name} color={colors.lane(name)} worktree={view.checkedOut.get(name)} t={t} />)}
      {gone && <BranchPill name={commit.lane} color={colors.lane(commit.lane)} t={t} />}
      {tags.map(tag => <span key={tag} className="ag-tagpill">{tag}</span>)}
      <span className="ag-subject" title={commit.subject}>{commit.subject}</span>
      <span className="ag-spacer" />
      <span className="ag-meta">
        {by !== undefined
          ? <CommitBy by={by} t={t} actions={actions} />
          : who === 'you'
            ? <span className="ag-avatar is-you" title={commit.author}>{t('commit.you').slice(0, 1)}</span>
            : who === 'other'
              ? <span className="ag-avatar is-other" title={commit.author}>{commit.author.slice(0, 1).toUpperCase()}</span>
              : <span title={commit.coAuthors.join(', ')}><VendorAvatar vendor={who} /></span>}
        <span className="ag-time">{age(t, commit.time, now)}</span>
        <span className="ag-sha" title={commit.id}>{shortSha(commit.id)}</span>
      </span>
    </div>
  )
}

/** The session that made a commit: its avatar, and a subagent's name (DESIGN.md "提交行"); opens its conversation. */
function CommitBy({ by, t, actions }: { by: CommitAuthor; t: Translate; actions: ProjectActions }) {
  const content = (
    <>
      {by.label !== null && <span className="ag-commit-by-name">{by.label}</span>}
      <VendorAvatar vendor={by.vendor} />
    </>
  )
  if (by.title === null) return <span className="ag-commit-by" title={t('commit.byGone')}>{content}</span>
  return (
    <button
      type="button" className="ag-commit-by" title={t('commit.by', { title: by.title, model: by.vendor.name })}
      onClick={(event) => { event.stopPropagation(); actions.openAgent(by.id) }}
    >
      {content}
    </button>
  )
}

interface SubagentLineProps {
  row: SubRow
  style: RowStyle
  t: Translate
  now: number
  actions: ProjectActions
  extra: string
  selected: boolean
  flash: boolean
  dim: boolean
  color: string
}

/** A subagent under its parent: indented by depth, its name, state, and current step (DESIGN.md "子 agent 行"). */function SubagentLine({ row, style, t, now, actions, extra, selected, flash, dim, color }: SubagentLineProps) {
  const { sub } = row
  const time = sub.since === null ? '' : sub.state === 'running' || sub.state === 'waiting' ? elapsed(t, now - sub.since) : age(t, sub.since, now)
  const indent = { ...style, paddingLeft: style.paddingLeft + (sub.depth - 1) * 14 }
  const approval = sub.state === 'waiting' && isApproval(sub.pending) ? sub.pending : null
  const [busy, setBusy] = useState(false)
  const answer = (outcome: 'allowed-once' | 'rejected') => (event: MouseEvent) => {
    event.stopPropagation()
    setBusy(true)
    actions.answer(sub, outcome).finally(() => setBusy(false))
  }
  return (
    <div
      className={`ag-row ag-row-sub is-${sub.state}${selected ? ' is-selected' : ''}${flash ? ' is-flash' : ''}${dim ? ' ag-dim' : ''}${extra}`}
      style={indent} data-row={row.key} onClick={() => actions.openAgent(sub.id)}
    >
      <span className="ag-sub-branch" aria-hidden>└</span>
      <button
        type="button" className="ag-title ag-sub-name" title={sub.title} aria-pressed={selected}
        onClick={(event) => { event.stopPropagation(); actions.openAgent(sub.id) }}
      >
        {sub.label}
      </button>
      <span className={`ag-state is-${sub.failed ? 'failed' : sub.state}`}>
        {sub.failed ? t('state.failed') : t(`state.${sub.state}`)}{time === '' ? '' : ` · ${time}`}
      </span>
      {sub.state === 'running' && sub.step !== null && (
        <span className="ag-step" title={sub.step.detail}>
          <span className="ag-step-tool">{sub.step.tool}</span>
          {sub.step.detail !== '' && <span className="ag-step-detail">{sub.step.detail}</span>}
        </span>
      )}
      {approval !== null && (
        <>
          <span className="ag-ask-command" title={actions.reasonText(approval)}>{sub.step?.detail ?? approval.toolName}</span>
          <span className="ag-spacer" />
          <button type="button" className="ag-btn is-small" disabled={busy || !approval.answerable} onClick={answer('rejected')}>{t('agent.reject')}</button>
          <button type="button" className="ag-btn is-small is-primary" disabled={busy || !approval.answerable} onClick={answer('allowed-once')}>{t('agent.allow')}</button>
        </>
      )}
      {sub.elsewhere !== null && (
        <>
          <span className="ag-spacer" />
          {sub.elsewhere.branch !== null && <BranchPill name={sub.elsewhere.branch} color={color} t={t} />}
          <span className="ag-muted ag-mono">{sub.elsewhere.name}</span>
        </>
      )}
    </div>
  )
}

/** You, in the worktree of the conversation you are looking at (DESIGN.md "你"). */
function YouLine({ row, style, t, extra }: { row: YouRow; style: RowStyle; t: Translate; extra: string }) {
  return (
    <div className={`ag-row ag-row-you${extra}`} style={style} data-row={row.key}>
      <span className="ag-you">{t('you.here')}</span>
    </div>
  )
}
