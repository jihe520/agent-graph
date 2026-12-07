/**
 * Combine one project's git graph with dsh's sessions into what the page draws: every session
 * placed on the worktree it works in, with its state, model family, and current step.
 * Pure: the page recomputes it whenever an input changes.
 */
import { basename, goneWorktreePath } from '../shared/path.ts'
import { isInside, type BranchInfo, type ChangeStat, type CommitInfo, type ProjectGraph, type ProjectProblem, type RepoGraph } from '../shared/protocol.ts'
import type { PendingInteraction, SessionStatusSnapshot, SessionSummary, WorkspaceSnapshot } from './dsh.ts'
import type { SeenState } from './seen.ts'
import { modelLabel, sessionModel, UNKNOWN_VENDOR, vendorOf, type Vendor } from './vendor.ts'

export type AgentState = 'waiting' | 'done' | 'running' | 'idle'

/** Who needs you first. Worktrees sort by their most urgent agent; 4 is reserved for "only you". */
export const STATE_RANK: Record<AgentState, number> = { waiting: 0, done: 1, running: 2, idle: 3 }
const RANK_NO_AGENTS = 5
const RANK_ONLY_YOU = 4
const RANK_MERGED = 6

/** Idle sessions in the main checkout are shown only if touched this recently, at most this many. */
const IDLE_WINDOW_MS = 24 * 60 * 60 * 1000
const IDLE_IN_PRIMARY = 4
/** Finished subagents stay listed this long; at most this many per parent, this many levels deep. */
const SUB_WINDOW_MS = 30 * 60 * 1000
const SUB_LIMIT = 6
const SUB_DEPTH = 3

export interface AgentView {
  id: string
  title: string
  state: AgentState
  /** The last turn ended with an error. */
  failed: boolean
  vendor: Vendor
  model: string | null
  /** The agent preset, when it is not the default one. */
  role: string | null
  /** Running: when the turn started. Done or idle: when the last turn ended. */
  since: number | null
  /** The latest tool call of the running turn. */
  step: { tool: string; detail: string } | null
  lastEnd: { at: number; reason: string; summary: string | null } | null
  pending: PendingInteraction | null
  updatedAt: number
  /** The activity projection has reached this row (a cold session may not have it until it is read). */
  known: boolean
  /** Subagents it spawned, depth first; only top-level agents have them. */
  subagents: SubagentView[]
}

export interface SubagentView extends AgentView {
  parentId: string
  /** 1 for a direct child. */
  depth: number
  /** The name the parent gave it. */
  label: string
  /** It works in another worktree than its parent: that worktree's lane, directory name and branch. */
  elsewhere: { lane: string; name: string; branch: string | null } | null
}

export interface WorktreeView {
  path: string
  name: string
  primary: boolean
  /** Lane key: the checked-out branch, or a synthetic lane for a detached HEAD. */
  lane: string
  branch: BranchInfo | null
  head: string | null
  changes: ChangeStat | null
  prunable: boolean
  merged: boolean
  /** You are here: the conversation you are looking at works in this worktree. */
  you: boolean
  agents: AgentView[]
  rank: number
}

/** The session a commit was credited to (DESIGN.md "提交是谁写的": the host's record first). */
export interface CommitAuthor {
  id: string
  /** Null when the session is no longer listed. */
  title: string | null
  vendor: Vendor
  /** The name its parent gave it, for a subagent. */
  label: string | null
}

export interface ProjectView {
  key: string
  title: string
  path: string
  problem: ProjectProblem | null
  repo: RepoGraph | null
  trunk: string | null
  worktrees: WorktreeView[]
  commits: readonly CommitInfo[]
  /** Branch names whose tip is this commit. */
  branchTips: Map<string, string[]>
  tags: Map<string, string[]>
  /** Worktree directory name, by the branch checked out in it. */
  checkedOut: Map<string, string>
  /** Sessions commits were credited to, by session id. */
  authors: Map<string, CommitAuthor>
  counts: Record<AgentState, number>
}

export interface ModelInputs {
  sessions: Readonly<Record<string, SessionSummary>>
  statuses: SessionStatusSnapshot
  workspaces: WorkspaceSnapshot
  seen: SeenState
  now: number
  /** The session you are looking at, when one is open: you are in the worktree it works in. */
  you: string | null
}

/** Preset ids that mean "no particular role". */
const DEFAULT_PRESETS = new Set(['default', 'standard', 'general', 'agent'])

export function agentView(summary: SessionSummary, inputs: ModelInputs): AgentView {
  const status = inputs.statuses.get(summary.id)
  const values = summary.projectionValues
  const activity = values?.agentGraphActivity
  const running = status?.running ?? summary.running
  const lastEnd = activity?.end == null ? null : { ...activity.end, summary: activity.end.summary ?? null }
  const seenAt = Math.max(inputs.seen.seen[summary.id] ?? 0, inputs.seen.since)
  let state: AgentState
  if (status?.pendingInteraction !== undefined) state = 'waiting'
  else if (running) state = 'running'
  else if (status?.completionUnread === true || (lastEnd !== null && lastEnd.at > seenAt)) state = 'done'
  else state = 'idle'
  const model = sessionModel(summary)
  const preset = values?.agentPreset ?? null
  return {
    id: summary.id,
    title: summary.displayTitle,
    state,
    failed: state === 'done' && lastEnd?.reason === 'error',
    vendor: vendorOf(model),
    model: modelLabel(model),
    role: preset !== null && !DEFAULT_PRESETS.has(preset) ? preset : null,
    since: state === 'running' || state === 'waiting' ? activity?.turn?.start ?? null : lastEnd?.at ?? (activity === undefined ? summary.updatedAt : null),
    // While it waits, the latest tool call is usually the one asking for approval.
    step: (state === 'running' || state === 'waiting') && activity?.tool != null ? { tool: activity.tool.name, detail: activity.tool.detail } : null,
    lastEnd,
    pending: status?.pendingInteraction ?? null,
    updatedAt: summary.updatedAt,
    known: activity !== undefined,
    subagents: [],
  }
}

/** Where a session works now: the worktree it entered, else where it started. */
export function sessionDir(summary: SessionSummary): string | null {
  return summary.projectionValues?.workingDirectory ?? summary.cwd ?? null
}

export function buildProject(project: ProjectGraph, inputs: ModelInputs): ProjectView {
  const repo = project.repo
  const archived = new Set(inputs.workspaces.archivedSessionIds)
  const members = new Set(inputs.workspaces.items
    .filter(ws => project.workspaceIds.includes(ws.workspaceId))
    .flatMap(ws => ws.sessionIds))

  const worktrees: WorktreeView[] = (repo?.worktrees ?? [{ path: project.path, primary: true, branch: null, head: null, locked: false, prunable: false, changes: null }])
    .map((wt) => {
      const branch = wt.branch === null ? null : repo?.branches.find(b => b.name === wt.branch) ?? null
      return {
        path: wt.path,
        name: basename(wt.path),
        primary: wt.primary,
        lane: wt.branch ?? (wt.head === null ? '' : `~HEAD@${basename(wt.path)}`),
        branch,
        head: wt.head,
        changes: wt.changes,
        prunable: wt.prunable,
        merged: branch?.merged === true,
        you: false,
        agents: [],
        rank: RANK_NO_AGENTS,
      }
    })
  // Deepest first, so a worktree nested inside the main checkout wins over it.
  const byDepth = [...worktrees].sort((a, b) => b.path.length - a.path.length)
  const primary = worktrees.find(wt => wt.primary) ?? worktrees[0]

  // Worktrees that are gone (removed from the graph, or by hand): the sessions that worked in them
  // have ended (DESIGN.md "移除 worktree").
  const gone = [
    ...project.operations.flatMap(op => op.action === 'remove-worktree' && op.worktree !== null ? [op.worktree] : []),
    ...(repo?.removedWorktrees ?? []),
  ]

  const children = new Map<string, SessionSummary[]>()
  for (const summary of Object.values(inputs.sessions)) {
    if (summary.parentId === undefined || archived.has(summary.id)) continue
    children.set(summary.parentId, [...children.get(summary.parentId) ?? [], summary])
  }
  /** Descendants of one agent, depth first: what is at work or just finished. */
  const subagentsOf = (parentId: string, parentHome: WorktreeView, depth: number): SubagentView[] => {
    if (depth > SUB_DEPTH) return []
    const list: SubagentView[] = (children.get(parentId) ?? []).flatMap((summary) => {
      const dir = sessionDir(summary)
      if (dir !== null && goneWorktreePath(dir, gone, worktrees) !== null) return []
      const home = dir === null ? undefined : byDepth.find(wt => isInside(dir, wt.path))
      return [{
        ...agentView(summary, inputs),
        parentId,
        depth,
        label: summary.projectionValues?.subagent?.label ?? summary.displayTitle,
        elsewhere: home === undefined || home === parentHome ? null : { lane: home.lane, name: home.name, branch: home.branch?.name ?? null },
      }]
    })
    return list
      .filter(sub => sub.state !== 'idle' || inputs.now - (sub.lastEnd?.at ?? sub.updatedAt) < SUB_WINDOW_MS)
      .sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || (b.lastEnd?.at ?? b.updatedAt) - (a.lastEnd?.at ?? a.updatedAt))
      .slice(0, SUB_LIMIT)
      .flatMap(sub => [sub, ...subagentsOf(sub.id, parentHome, depth + 1)])
  }

  for (const summary of Object.values(inputs.sessions)) {
    if (summary.origin === 'subagent' || summary.parentId !== undefined || summary.blank || archived.has(summary.id)) continue
    const dir = sessionDir(summary)
    if (dir !== null && goneWorktreePath(dir, gone, worktrees) !== null) continue
    let home = dir === null ? undefined : byDepth.find(wt => isInside(dir, wt.path))
    if (home === undefined && members.has(summary.id)) home = primary
    if (home === undefined) continue
    home.agents.push({ ...agentView(summary, inputs), subagents: subagentsOf(summary.id, home, 1) })
  }

  // You are in the worktree of the conversation you are looking at (DESIGN.md "你").
  const looking = inputs.you === null ? undefined : inputs.sessions[inputs.you]
  const youDir = looking === undefined ? null : sessionDir(looking)
  const youHome = youDir === null || goneWorktreePath(youDir, gone, worktrees) !== null ? undefined : byDepth.find(wt => isInside(youDir, wt.path))
  if (youHome !== undefined) youHome.you = true

  const counts: Record<AgentState, number> = { waiting: 0, done: 0, running: 0, idle: 0 }
  for (const wt of worktrees) {
    // Merging is accepting the work (DESIGN.md: after a merge the worktree's sessions end), so nothing
    // in a merged worktree is still waiting to be checked.
    if (wt.merged) wt.agents = wt.agents.map(agent => agent.state === 'done' ? { ...agent, state: 'idle' as const, failed: false } : agent)
    wt.agents.sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || b.updatedAt - a.updatedAt)
    // Old idle sessions in the main checkout are history, not "now".
    if (wt.primary) {
      let idle = 0
      wt.agents = wt.agents.filter(agent => agent.state !== 'idle'
        || (inputs.now - agent.updatedAt < IDLE_WINDOW_MS && ++idle <= IDLE_IN_PRIMARY))
    }
    // A subagent waiting for you needs you as much as its parent would; its other states are the parent's business.
    let subWaiting = 0
    for (const agent of wt.agents) {
      counts[agent.state]++
      subWaiting += agent.subagents.filter(sub => sub.state === 'waiting').length
    }
    counts.waiting += subWaiting
    wt.rank = wt.merged ? RANK_MERGED
      : subWaiting > 0 ? STATE_RANK.waiting
      : wt.agents.length > 0 ? Math.min(...wt.agents.map(a => STATE_RANK[a.state]))
      : wt.you ? RANK_ONLY_YOU : RANK_NO_AGENTS
  }
  worktrees.sort((a, b) => a.rank - b.rank || Number(b.primary) - Number(a.primary) || a.path.localeCompare(b.path))

  const branchTips = new Map<string, string[]>()
  const checkedOut = new Map<string, string>()
  for (const wt of worktrees) if (wt.branch !== null) checkedOut.set(wt.branch.name, wt.name)
  for (const branch of repo?.branches ?? []) {
    const list = branchTips.get(branch.tip) ?? []
    // Checked-out branches first, the trunk before them.
    if (branch.name === repo?.trunk) list.unshift(branch.name)
    else if (checkedOut.has(branch.name)) list.splice(list[0] === repo?.trunk ? 1 : 0, 0, branch.name)
    else list.push(branch.name)
    branchTips.set(branch.tip, list)
  }
  const tags = new Map<string, string[]>()
  for (const tag of repo?.tags ?? []) tags.set(tag.target, [...tags.get(tag.target) ?? [], tag.name])
  const authors = new Map<string, CommitAuthor>()
  for (const commit of repo?.commits ?? []) {
    if (commit.session === undefined || authors.has(commit.session)) continue
    const summary = inputs.sessions[commit.session]
    authors.set(commit.session, {
      id: commit.session,
      title: summary?.displayTitle ?? null,
      vendor: summary === undefined ? UNKNOWN_VENDOR : vendorOf(sessionModel(summary)),
      label: summary?.parentId === undefined ? null : summary.projectionValues?.subagent?.label ?? summary.displayTitle,
    })
  }

  return {
    key: project.key,
    title: project.title,
    path: project.path,
    problem: project.problem,
    repo,
    trunk: repo?.trunk ?? null,
    worktrees,
    commits: repo?.commits ?? [],
    branchTips,
    tags,
    checkedOut,
    authors,
    counts,
  }
}
