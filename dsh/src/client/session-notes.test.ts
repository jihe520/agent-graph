import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BranchInfo, Operation, ProjectGraph, WorktreeInfo } from '../shared/protocol.ts'
import { notesFor } from './session-notes.ts'

const branch = (name: string, merged: boolean): BranchInfo => ({
  name, tip: name, upstream: null, upstreamAhead: 0, upstreamBehind: 0, upstreamGone: false, ahead: 0, behind: 0, merged,
})
const worktree = (path: string, name: string, primary = false): WorktreeInfo => ({
  path, primary, branch: name, head: name, locked: false, prunable: false, changes: null,
})
const op = (action: Operation['action'], at: number, sessions: string[], worktree: string | null = '/w/feat'): Operation => ({
  at, action, branch: 'feat', worktree, trunk: 'main', detail: null, sessions,
})

function project(worktrees: WorktreeInfo[], branches: BranchInfo[], operations: Operation[], removedWorktrees: string[] = [], key = '/w/main/.git'): ProjectGraph {
  return {
    key, rev: 1, workspaceIds: ['w'], title: 'main', path: '/w/main', problem: null, operations,
    repo: { trunk: 'main', worktrees, branches, tags: [], commits: [], more: false, user: { name: null, email: null }, remotes: [], removedWorktrees },
  }
}

test('a session in a merged worktree has ended; the merge is its reason, not one more line', () => {
  const operations = [op('merge', 30, ['a']), op('rebase', 20, ['a']), op('commit', 10, ['b'])]
  const graph = [project([worktree('/w/main', 'main', true), worktree('/w/feat', 'feat')], [branch('main', false), branch('feat', true)], operations)]
  assert.deepEqual(notesFor('a', '/w/feat/src', graph), {
    status: { kind: 'merged', branch: 'feat', trunk: 'main', at: 30 },
    operations: [operations[1]],
  })
  // Merged outside the graph: still over, with no time to show.
  assert.deepEqual(notesFor('c', '/w/feat', [project(graph[0]!.repo!.worktrees, graph[0]!.repo!.branches, [])]).status,
    { kind: 'merged', branch: 'feat', trunk: 'main', at: 0 })
  // Work on a branch that is not merged: only the operations it was part of.
  assert.deepEqual(notesFor('b', '/w/main', graph), { status: null, operations: [operations[2]] })
})

test('a session whose worktree was removed has no working directory; one elsewhere has no status', () => {
  const operations = [op('remove-worktree', 40, []), op('merge', 30, ['a'])]
  const graph = [project([worktree('/w/main', 'main', true)], [branch('main', false), branch('feat', true)], operations)]
  assert.deepEqual(notesFor('a', '/w/feat', graph), {
    status: { kind: 'removed', worktree: '/w/feat', branch: 'feat', at: 40 },
    operations: [operations[1]],
  })
  assert.deepEqual(notesFor('a', '/elsewhere', graph), { status: null, operations: [operations[1]] })
  assert.deepEqual(notesFor('a', null, graph), { status: null, operations: [operations[1]] })
})

test('a merge in another project does not end a session here', () => {
  // Both projects have a branch called `feat`; only the other one's was merged from the graph.
  const other = project([worktree('/o/main', 'main', true)], [branch('main', false), branch('feat', true)], [op('merge', 30, [], '/o/feat')], [], '/o/main/.git')
  const here = project([worktree('/w/main', 'main', true), worktree('/w/feat', 'feat')], [branch('main', false), branch('feat', true)], [])
  assert.deepEqual(notesFor('a', '/w/feat', [other, here]).status, { kind: 'merged', branch: 'feat', trunk: 'main', at: 0 })
})

test('a worktree removed inside another worktree is gone, not part of the outer one', () => {
  const operations = [op('remove-worktree', 40, [], '/w/main/wt-feat')]
  const graph = [project([worktree('/w/main', 'main', true)], [branch('main', false), branch('feat', false)], operations)]
  assert.deepEqual(notesFor('a', '/w/main/wt-feat/src', graph), {
    status: { kind: 'removed', worktree: '/w/main/wt-feat', branch: 'feat', at: 40 },
    operations: [],
  })
  // Checked out again at the same path: the session works there.
  const again = [project([worktree('/w/main', 'main', true), worktree('/w/main/wt-feat', 'feat')], [branch('main', false), branch('feat', false)], operations)]
  assert.deepEqual(notesFor('a', '/w/main/wt-feat/src', again), { status: null, operations: [] })
})

test('a worktree removed by hand still ends the session, without a branch or a time to show', () => {
  const graph = [project([worktree('/w/main', 'main', true)], [branch('main', false), branch('feat', false)], [], ['/w/feat'])]
  assert.deepEqual(notesFor('a', '/w/feat/src', graph), {
    status: { kind: 'removed', worktree: '/w/feat', branch: null, at: 0 },
    operations: [],
  })
  // A directory that was never a worktree of this repository is left alone.
  assert.deepEqual(notesFor('a', '/elsewhere', graph), { status: null, operations: [] })
})
