/**
 * Geometry of one project's graph, ported from the reference prototype (index.html: layout, drawLanes).
 * Rows: the "now" band (each worktree, then its agents), a gap, then history newest first.
 * Lanes: the trunk on lane 0; every other lane right of the lane it forked from, spanning from its
 * fork point to its newest row; lanes whose spans do not overlap share a column.
 */
import type { CommitInfo } from '../shared/protocol.ts'
import type { AgentView, ProjectView, SubagentView, WorktreeView } from './model.ts'

export const ROW_H = { wt: 34, agent: 48, sub: 28, you: 28, commit: 30 } as const
export const BAND_GAP = 14
export const LANE_W = 18
export const PAD = 10
/** Commits always shown below the band in compact columns. */
export const RECENT = 6

interface RowBase { key: string; lane: string; y: number; height: number }
export type WorktreeRow = RowBase & { kind: 'wt'; wt: WorktreeView }
export type AgentRow = RowBase & { kind: 'agent'; wt: WorktreeView; agent: AgentView; lead: boolean }
/** A subagent under its parent; `lane` is its own worktree's when it works elsewhere. */
export type SubRow = RowBase & { kind: 'sub'; wt: WorktreeView; agent: AgentView; sub: SubagentView }
/** You, in the worktree of the conversation you are looking at. */
export type YouRow = RowBase & { kind: 'you'; wt: WorktreeView }
export type CommitRow = RowBase & { kind: 'commit'; commit: CommitInfo }
export type Row = WorktreeRow | AgentRow | SubRow | YouRow | CommitRow

export interface Layout {
  rows: Row[]
  /** The band's rows come first. */
  bandCount: number
  /** Bottom edge of the band. */
  bandBottom: number
  /** Column of every lane. */
  lane: Map<string, number>
  lanes: number
  /** Total height of the rows. */
  height: number
  rowOf: Map<string, number>
  /** Loaded commits left out by compact mode. */
  folded: number
}

export interface LayoutOptions {
  showWorktrees: boolean
  showSubagents: boolean
  /** End history at the oldest commit something in the band sits on (at least RECENT commits). */
  compact: boolean
}

export function layoutProject(view: ProjectView, options: LayoutOptions): Layout {
  const rows: Row[] = []
  const inBand: WorktreeView[] = []
  for (const wt of view.worktrees) {
    if (!options.showWorktrees && wt.agents.length === 0 && !wt.you) continue
    inBand.push(wt)
    if (options.showWorktrees) rows.push({ kind: 'wt', key: `wt:${wt.path}`, lane: wt.lane, y: 0, height: ROW_H.wt, wt })
    wt.agents.forEach((agent, i) => {
      rows.push({ kind: 'agent', key: `a:${agent.id}`, lane: wt.lane, y: 0, height: ROW_H.agent, wt, agent, lead: i === 0 })
      if (!options.showSubagents) return
      for (const sub of agent.subagents) {
        rows.push({ kind: 'sub', key: `s:${sub.id}`, lane: sub.elsewhere?.lane ?? wt.lane, y: 0, height: ROW_H.sub, wt, agent, sub })
      }
    })
    if (wt.you) rows.push({ kind: 'you', key: `you:${wt.path}`, lane: wt.lane, y: 0, height: ROW_H.you, wt })
  }
  const bandCount = rows.length

  const commits = view.commits
  const index = new Map(commits.map((commit, i) => [commit.id, i]))
  let shown = commits.length
  if (options.compact) {
    const anchors = inBand.map(wt => (wt.head === null ? -1 : index.get(wt.head) ?? -1) + 1)
    shown = Math.min(commits.length, Math.max(RECENT, ...anchors))
  }
  for (const commit of commits.slice(0, shown)) {
    rows.push({ kind: 'commit', key: `c:${commit.id}`, lane: commit.lane, y: 0, height: ROW_H.commit, commit })
  }

  let y = 0
  rows.forEach((row, i) => {
    if (i === bandCount && bandCount > 0) y += BAND_GAP
    row.y = y + row.height / 2
    y += row.height
  })
  const last = rows[bandCount - 1]
  const bandBottom = last === undefined ? 0 : last.y + last.height / 2
  const rowOf = new Map<string, number>()
  rows.forEach((row, i) => { if (row.kind === 'commit') rowOf.set(row.commit.id, i) })

  // Spans: the rows each lane occupies, including the curves into and out of it.
  const span = new Map<string, { top: number; bottom: number }>()
  const touch = (lane: string, i: number): void => {
    const s = span.get(lane)
    if (s === undefined) span.set(lane, { top: i, bottom: i })
    else { s.top = Math.min(s.top, i); s.bottom = Math.max(s.bottom, i) }
  }
  rows.forEach((row, i) => {
    touch(row.lane, i)
    if (row.kind === 'commit') {
      row.commit.parents.forEach((id, k) => {
        const parent = rowOf.get(id)
        if (parent === undefined) {
          if (k === 0) touch(row.lane, rows.length)
          return
        }
        const parentLane = (rows[parent] as Row).lane
        if (parentLane === row.lane) return
        if (k === 0) touch(row.lane, parent)
        else touch(parentLane, i)
      })
    } else if (row.kind === 'sub' && row.sub.elsewhere !== null) {
      // The dotted line from the parent agent runs in the subagent's own lane.
      const parent = rows.findIndex(r => r.kind === 'agent' && r.agent === row.agent)
      if (parent >= 0) touch(row.lane, parent)
    } else if (row.wt.head !== null) {
      const head = rowOf.get(row.wt.head)
      if (head !== undefined) touch(row.lane, head)
    }
  })

  // The lane each lane forked from: its oldest commit's first parent, or for a lane without
  // commits of its own (a fresh worktree branch), the commit its worktree sits on.
  const byId = new Map(commits.map(commit => [commit.id, commit]))
  const oldest = new Map<string, CommitInfo>()
  for (const commit of commits) oldest.set(commit.lane, commit)
  const forkedFrom = (key: string): string | null => {
    const first = oldest.get(key)
    const base = first !== undefined ? first.parents[0] : view.worktrees.find(wt => wt.lane === key)?.head
    return (base === undefined || base === null ? undefined : byId.get(base)?.lane) ?? view.trunk
  }

  const lane = new Map<string, number>()
  const taken: { top: number; bottom: number }[][] = []
  const trunk = view.trunk !== null && span.has(view.trunk) ? view.trunk : null
  if (trunk !== null) {
    lane.set(trunk, 0)
    taken[0] = [span.get(trunk) as { top: number; bottom: number }]
  }
  const others = [...span.keys()].filter(key => key !== trunk).sort((a, b) => {
    const sa = span.get(a) as { top: number; bottom: number }
    const sb = span.get(b) as { top: number; bottom: number }
    return sb.bottom - sa.bottom || sa.top - sb.top
  })
  for (const key of others) {
    const s = span.get(key) as { top: number; bottom: number }
    const parent = forkedFrom(key)
    const base = parent === null || parent === key ? undefined : lane.get(parent)
    let column = base === undefined ? (trunk === null ? 0 : 1) : base + 1
    while ((taken[column] ?? []).some(o => s.top <= o.bottom && o.top <= s.bottom)) column++
    lane.set(key, column)
    ;(taken[column] ??= []).push(s)
  }
  const lanes = lane.size === 0 ? 1 : Math.max(...lane.values()) + 1
  return { rows, bandCount, bandBottom, lane, lanes, height: y, rowOf, folded: commits.length - shown }
}

/** Horizontal center of a lane column. */
export function laneX(column: number): number {
  return PAD + column * LANE_W + LANE_W / 2
}

export interface Edge {
  key: string
  d: string
  /** Lane whose color the edge takes. */
  lane: string
  style: 'solid' | 'dashed' | 'dotted'
  /** The edge continues into history below what is shown. */
  open: boolean
}

/**
 * The lines of the graph: parent edges between commits, each band group's lane, and the dashed
 * drop from a worktree's last row to the commit it sits on.
 * @param bottom - y where edges to commits that are not shown end.
 */
export function edgesOf(layout: Layout, bottom: number): Edge[] {
  const { rows, rowOf } = layout
  const x = (key: string): number => laneX(layout.lane.get(key) ?? 0)
  const curve = (x1: number, y1: number, x2: number, y2: number): string => {
    const mid = (y1 + y2) / 2
    return `C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`
  }
  const edges: Edge[] = []
  for (const row of rows) {
    if (row.kind !== 'commit') continue
    const x1 = x(row.lane)
    const y1 = row.y
    row.commit.parents.forEach((id, k) => {
      const parentIndex = rowOf.get(id)
      if (parentIndex === undefined) {
        if (k === 0) edges.push({ key: `${row.key}>${id}`, d: `M${x1} ${y1}V${bottom}`, lane: row.lane, style: 'solid', open: true })
        return
      }
      const parent = rows[parentIndex] as CommitRow
      const x2 = x(parent.lane)
      const y2 = parent.y
      if (parent.lane === row.lane) {
        edges.push({ key: `${row.key}>${id}`, d: `M${x1} ${y1}V${y2}`, lane: row.lane, style: 'solid', open: false })
      } else if (k === 0) {
        const cy = Math.max(y1, y2 - ROW_H.commit)
        edges.push({ key: `${row.key}>${id}`, d: `M${x1} ${y1}V${cy}${curve(x1, cy, x2, y2)}`, lane: row.lane, style: 'solid', open: false })
      } else {
        const cy = Math.min(y2, y1 + ROW_H.commit)
        edges.push({ key: `${row.key}>${id}`, d: `M${x1} ${y1}${curve(x1, y1, x2, cy)}V${y2}`, lane: parent.lane, style: 'solid', open: false })
      }
    })
  }
  // Band: each worktree's rows share its lane; a dashed line drops from the last one to its commit.
  const groups = new Map<WorktreeView, Row[]>()
  for (const row of rows.slice(0, layout.bandCount)) {
    if (row.kind === 'commit' || row.lane !== row.wt.lane) continue
    groups.set(row.wt, [...groups.get(row.wt) ?? [], row])
  }
  // A subagent in a worktree of its own hangs off its parent with a dotted line (DESIGN.md "泳道与标记").
  for (const row of rows.slice(0, layout.bandCount)) {
    if (row.kind !== 'sub' || row.sub.elsewhere === null) continue
    const parent = rows.find(r => r.kind === 'agent' && r.agent === row.agent)
    if (parent === undefined) continue
    const xa = x(parent.lane) + 12
    const xs = x(row.lane)
    edges.push({ key: `${row.key}~parent`, d: `M${xa} ${parent.y}C${xs} ${parent.y} ${xs} ${parent.y} ${xs} ${row.y - 5}`, lane: row.lane, style: 'dotted', open: false })
  }
  for (const [wt, list] of groups) {
    const lx = x(wt.lane)
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1] as Row
      const b = list[i] as Row
      edges.push({ key: `${b.key}^`, d: `M${lx} ${a.y}V${b.y}`, lane: wt.lane, style: 'solid', open: false })
    }
    const head = wt.head === null ? undefined : rowOf.get(wt.head)
    const lastRow = list[list.length - 1] as Row
    if (head === undefined) continue
    const target = rows[head] as CommitRow
    const y2 = target.y
    const cy = Math.max(lastRow.y, y2 - ROW_H.commit)
    const d = target.lane === wt.lane
      ? `M${lx} ${lastRow.y}V${y2}`
      : `M${lx} ${lastRow.y}V${cy}${curve(lx, cy, x(target.lane), y2)}`
    edges.push({ key: `${lastRow.key}~head`, d, lane: wt.lane, style: 'dashed', open: false })
  }
  return edges
}
