import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BranchInfo, Operation, ProjectGraph, WorktreeInfo } from '../shared/protocol.ts'
import type { SessionSummary, WorkspaceSnapshot } from './dsh.ts'
import { buildProject, type ModelInputs } from './model.ts'

const branch = (name: string): BranchInfo => ({
  name, tip: name, upstream: null, upstreamAhead: 0, upstreamBehind: 0, upstreamGone: false, ahead: 0, behind: 0, merged: false,
})
const worktree = (path: string, name: string, primary = false): WorktreeInfo => ({
  path, primary, branch: name, head: name, locked: false, prunable: false, changes: null,
})
const session = (id: string, cwd: string, parentId?: string, running = true): SessionSummary => ({
  id, cwd, displayTitle: id, running, blank: false, updatedAt: 1_000, ...(parentId === undefined ? {} : { parentId }),
})

const inputs = (sessions: SessionSummary[], you: string | null = null): ModelInputs => ({
  sessions: Object.fromEntries(sessions.map(summary => [summary.id, summary])),
  statuses: new Map(),
  workspaces: {
    items: [{ workspaceId: 'w', path: '/w/main', title: 'main', sessionIds: sessions.map(summary => summary.id) }],
    archivedSessionIds: [],
    phase: 'ready',
  } satisfies WorkspaceSnapshot,
  seen: { since: 0, seen: {} },
  now: 1_000,
  you,
})

function project(worktrees: WorktreeInfo[], operations: Operation[], removedWorktrees: string[] = []): ProjectGraph {
  return {
    key: '/w/main/.git', rev: 1, workspaceIds: ['w'], title: 'main', path: '/w/main', problem: null, operations,
    repo: {
      trunk: 'main', worktrees, branches: [branch('main'), branch('feat')], tags: [], commits: [], more: false,
      user: { name: null, email: null }, remotes: [], removedWorktrees,
    },
  }
}

const removal = (path: string): Operation => ({ at: 40, action: 'remove-worktree', branch: 'feat', worktree: path, trunk: 'main', detail: null, sessions: [] })

test('a session in a removed worktree is not shown anywhere, not even in the worktree around it', () => {
  // The removed worktree sat inside the main checkout, which still exists.
  const graph = project([worktree('/w/main', 'main', true)], [removal('/w/main/wt-feat')])
  const view = buildProject(graph, inputs([
    session('gone', '/w/main/wt-feat'),
    session('here', '/w/main'),
    session('sub', '/w/main/wt-feat', 'here'),
  ]))
  assert.deepEqual(view.worktrees.flatMap(wt => wt.agents.map(agent => agent.id)), ['here'])
  assert.deepEqual(view.worktrees.flatMap(wt => wt.agents.flatMap(agent => agent.subagents.map(sub => sub.id))), [])
})

test('a worktree removed by hand ends its sessions too', () => {
  const graph = project([worktree('/w/main', 'main', true)], [], ['/w/feat'])
  const view = buildProject(graph, inputs([session('gone', '/w/feat'), session('here', '/w/main')]))
  assert.deepEqual(view.worktrees.flatMap(wt => wt.agents.map(agent => agent.id)), ['here'])
})

test('a worktree checked out again at the same path is not gone', () => {
  const graph = project([worktree('/w/main', 'main', true), worktree('/w/feat', 'feat')], [removal('/w/feat')], ['/w/feat'])
  const view = buildProject(graph, inputs([session('back', '/w/feat')]))
  assert.deepEqual(view.worktrees.flatMap(wt => wt.agents.map(agent => agent.id)), ['back'])
})

test('you are in the worktree of the conversation you are looking at', () => {
  const graph = project([worktree('/w/main', 'main', true), worktree('/w/feat', 'feat')], [])
  const view = buildProject(graph, inputs([session('a', '/w/main'), session('b', '/w/feat')], 'b'))
  assert.deepEqual(view.worktrees.map(wt => [wt.path, wt.you]), [['/w/main', false], ['/w/feat', true]])
  // Nothing open, or a session that is not listed: no worktree is yours.
  assert.deepEqual(buildProject(graph, inputs([session('a', '/w/main')])).worktrees.map(wt => wt.you), [false, false])
  assert.deepEqual(buildProject(graph, inputs([session('a', '/w/main')], 'elsewhere')).worktrees.map(wt => wt.you), [false, false])
})

test('a worktree with only you ranks below one with an agent and above one with none', () => {
  const graph = project([worktree('/w/a', 'a'), worktree('/w/b', 'b'), worktree('/w/c', 'c')], [])
  // An idle agent in /w/a; you look at a subagent of it that works in /w/b; nobody in /w/c.
  const view = buildProject(graph, inputs([session('idle', '/w/a', undefined, false), session('me', '/w/b', 'idle')], 'me'))
  assert.deepEqual(view.worktrees.map(wt => [wt.path, wt.you]), [['/w/a', false], ['/w/b', true], ['/w/c', false]])
})
