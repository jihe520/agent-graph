/**
 * Git quick actions on one branch (DESIGN.md "git 操作"): which are available, the most fundamental
 * reason for each that is not, and the exact commands each would run. Pure; the browser draws the
 * menu with it and the Host re-checks with a fresh read of the repository before running anything.
 */
import type { BranchInfo, RepoGraph, WorktreeInfo } from './protocol.ts'

export type ActionKind = 'commit' | 'push' | 'merge' | 'rebase' | 'remove-worktree' | 'delete-branch'

/** What only the browser knows: which sessions are still at work. */
export interface ActionFacts {
  /** Sessions running or waiting in the branch's worktree. */
  writing: number
  /** Sessions running or waiting in the worktree that has the trunk checked out. */
  trunkWriting: number
}

/** A translatable message: an i18n key below `git.` and its parameters. */
export interface Note {
  key: string
  params?: Record<string, string | number>
}

export interface ActionState {
  kind: ActionKind
  available: boolean
  /** Why it is not available; only the first failing condition, the most fundamental one. */
  reason?: Note
  /** Context shown beside the label: +a −d, ↑n, first push, ↓n, … */
  hint?: Note
  /** The commands, as argv, in the directory each runs in. */
  steps: ActionStep[]
  /** Destructive: needs a second click. */
  confirm: boolean
}

export interface ActionStep {
  cwd: string
  args: string[]
}

export interface ActionInput {
  repo: RepoGraph
  branch: string
  facts: ActionFacts
  /** Commit message, for `commit`. */
  message?: string
}

const DEFAULT_MESSAGE = 'chore: checkpoint'

/** Every action that applies to the branch, in menu order. */
export function gitActions(input: ActionInput): ActionState[] {
  const { repo, branch, facts } = input
  const info = repo.branches.find(b => b.name === branch)
  if (info === undefined) return []
  const trunk = repo.trunk
  const wt = repo.worktrees.find(w => w.branch === branch) ?? null
  const trunkWt = trunk === null ? null : repo.worktrees.find(w => w.branch === trunk) ?? null
  const top = repo.worktrees.find(w => w.primary)?.path ?? wt?.path ?? trunkWt?.path ?? ''
  const isTrunk = branch === trunk
  const dirty = isDirty(wt)

  const actions: ActionState[] = [
    commit(wt, info, dirty, input.message),
    push(repo, info, wt?.path ?? top),
  ]
  if (!isTrunk && trunk !== null) {
    actions.push(merge(info, trunk, trunkWt, facts, dirty))
    actions.push(rebase(info, trunk, wt, facts, dirty, basedOnIt(repo, branch)))
  }
  if (wt !== null) actions.push(removeWorktree(wt, facts, dirty, top))
  else actions.push(deleteBranch(info, isTrunk, basedOnIt(repo, branch), top))
  return actions
}

function commit(wt: WorktreeInfo | null, info: BranchInfo, dirty: boolean, message: string | undefined): ActionState {
  const base = { kind: 'commit' as const, confirm: false }
  if (wt === null) return { ...base, available: false, reason: { key: 'reason.not-checked-out' }, steps: [] }
  if (info.merged) return { ...base, available: false, reason: { key: 'reason.merged' }, steps: [] }
  if (!dirty) return { ...base, available: false, reason: { key: 'reason.no-changes' }, steps: [] }
  const changes = wt.changes ?? { files: 0, added: 0, deleted: 0, untracked: 0 }
  const msg = message?.trim() || DEFAULT_MESSAGE
  // New files an agent created belong in the commit too, so they are staged first.
  const steps: ActionStep[] = changes.untracked > 0
    ? [{ cwd: wt.path, args: ['add', '-A'] }, { cwd: wt.path, args: ['commit', '-m', msg] }]
    : [{ cwd: wt.path, args: ['commit', '-am', msg] }]
  const hint: Note = changes.untracked === 0
    ? { key: 'hint.changes', params: { added: changes.added, deleted: changes.deleted } }
    : changes.files === 0
      ? { key: 'hint.new-files', params: { untracked: changes.untracked } }
      : { key: 'hint.changes-new', params: { added: changes.added, deleted: changes.deleted, untracked: changes.untracked } }
  return { ...base, available: true, hint, steps }
}

function push(repo: RepoGraph, info: BranchInfo, cwd: string): ActionState {
  const base = { kind: 'push' as const }
  const remote = info.upstream?.split('/')[0] ?? (repo.remotes.includes('origin') ? 'origin' : repo.remotes[0])
  if (info.merged) return { ...base, confirm: false, available: false, reason: { key: 'reason.merged' }, steps: [] }
  if (remote === undefined) return { ...base, confirm: false, available: false, reason: { key: 'reason.no-remote' }, steps: [] }
  if (info.upstream === null || info.upstreamGone) {
    return { ...base, confirm: false, available: true, hint: { key: 'hint.first-push' }, steps: [{ cwd, args: ['push', '-u', remote, info.name] }] }
  }
  if (info.upstreamAhead === 0 && info.upstreamBehind === 0) {
    return { ...base, confirm: false, available: false, reason: { key: 'reason.in-sync', params: { remote } }, steps: [] }
  }
  // Behind the upstream with nothing new: there is nothing to push.
  if (info.upstreamAhead === 0) {
    return { ...base, confirm: false, available: false, reason: { key: 'reason.behind-upstream', params: { count: info.upstreamBehind } }, steps: [] }
  }
  if (info.upstreamBehind > 0) {
    // Diverged, as after a rebase: overwrite, but only the remote state this repository last saw.
    return { ...base, confirm: true, available: true, hint: { key: 'hint.force-push' }, steps: [{ cwd, args: ['push', '--force-with-lease', remote, info.name] }] }
  }
  return { ...base, confirm: false, available: true, hint: { key: 'hint.ahead', params: { count: info.upstreamAhead } }, steps: [{ cwd, args: ['push', remote, info.name] }] }
}

function merge(info: BranchInfo, trunk: string, trunkWt: WorktreeInfo | null, facts: ActionFacts, dirty: boolean): ActionState {
  const base = { kind: 'merge' as const, confirm: false }
  const refuse = (key: string, params?: Note['params']): ActionState => ({ ...base, available: false, reason: { key, ...(params === undefined ? {} : { params }) }, steps: [] })
  if (info.merged) return refuse('reason.merged')
  if (info.ahead === 0) return refuse('reason.no-commits')
  if (facts.writing > 0) return refuse('reason.agent-writing')
  if (dirty) return refuse('reason.dirty')
  if (trunkWt === null) return refuse('reason.trunk-not-checked-out', { trunk })
  if (facts.trunkWriting > 0) return refuse('reason.trunk-busy', { trunk })
  if (isDirty(trunkWt)) return refuse('reason.trunk-dirty', { trunk })
  return {
    ...base,
    available: true,
    hint: { key: 'hint.commits', params: { count: info.ahead } },
    steps: [{ cwd: trunkWt.path, args: ['merge', '--no-ff', '--no-edit', info.name] }],
  }
}

function rebase(info: BranchInfo, trunk: string, wt: WorktreeInfo | null, facts: ActionFacts, dirty: boolean, children: number): ActionState {
  const base = { kind: 'rebase' as const, confirm: false }
  const refuse = (key: string, params?: Note['params']): ActionState => ({ ...base, available: false, reason: { key, ...(params === undefined ? {} : { params }) }, steps: [] })
  if (info.merged) return refuse('reason.merged')
  if (info.behind === 0) return refuse('reason.up-to-date', { trunk })
  if (wt === null) return refuse('reason.not-checked-out')
  if (facts.writing > 0) return refuse('reason.agent-writing')
  if (dirty) return refuse('reason.dirty')
  if (children > 0) return refuse('reason.based-on', { count: children })
  return { ...base, available: true, hint: { key: 'hint.behind', params: { count: info.behind } }, steps: [{ cwd: wt.path, args: ['rebase', trunk] }] }
}

function removeWorktree(wt: WorktreeInfo, facts: ActionFacts, dirty: boolean, top: string): ActionState {
  const base = { kind: 'remove-worktree' as const, confirm: true }
  const refuse = (key: string): ActionState => ({ ...base, available: false, reason: { key }, steps: [] })
  if (wt.primary) return refuse('reason.primary')
  if (facts.writing > 0) return refuse('reason.agent-working')
  if (dirty) return refuse('reason.dirty')
  if (wt.locked) return refuse('reason.locked')
  // Run from the main worktree: git will not remove the directory it is running in.
  return { ...base, available: true, hint: { key: 'hint.branch-kept' }, steps: [{ cwd: top, args: ['worktree', 'remove', wt.path] }] }
}

function deleteBranch(info: BranchInfo, isTrunk: boolean, children: number, cwd: string): ActionState {
  const base = { kind: 'delete-branch' as const, confirm: true }
  if (isTrunk) return { ...base, available: false, reason: { key: 'reason.is-trunk' }, steps: [] }
  if (children > 0) return { ...base, available: false, reason: { key: 'reason.based-on', params: { count: children } }, steps: [] }
  return {
    ...base,
    available: true,
    hint: info.merged ? { key: 'hint.merged-branch' } : info.ahead === 0 ? { key: 'hint.no-own-commits' } : { key: 'hint.unmerged-commits', params: { count: info.ahead } },
    steps: [{ cwd, args: ['branch', '-D', info.name] }],
  }
}

function isDirty(wt: WorktreeInfo | null): boolean {
  return wt?.changes != null && (wt.changes.files > 0 || wt.changes.untracked > 0)
}

/** How many other branches were forked from this one (their oldest commit's parent is on it). */
export function basedOnIt(repo: RepoGraph, branch: string): number {
  const laneOf = new Map(repo.commits.map(c => [c.id, c.lane]))
  const oldest = new Map<string, string | undefined>()
  for (const commit of repo.commits) oldest.set(commit.lane, commit.parents[0])
  const real = new Set(repo.branches.map(b => b.name))
  let count = 0
  for (const [lane, parent] of oldest) {
    if (lane === branch || !real.has(lane) || parent === undefined) continue
    if (laneOf.get(parent) === branch) count++
  }
  return count
}

/** A command as it would be typed in a shell, for display. */
export function commandLine(step: ActionStep, formatDir: (path: string) => string = path => path): string {
  const quote = (arg: string): string => /^[\w./:@%+=,~-]+$/.test(arg) ? arg : `"${arg.replace(/(["\\$`])/g, '\\$1')}"`
  return ['git', '-C', quote(formatDir(step.cwd)), ...step.args.map(quote)].join(' ')
}
